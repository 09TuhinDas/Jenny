import { type Context, Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { HTTPException } from 'hono/http-exception'
import { secureHeaders } from 'hono/secure-headers'
import { admin } from './admin'
import { type Client, formatPhone, getClient, getClientByTwilioNumber } from './clients'
import {
  type Conversation,
  getConversation,
  getMessages,
  handleDeliveryFailure,
  handleInboundText,
  handleMissedCall,
  textCustomer,
} from './conversations'
import { runCron } from './cron'
import { connect, consentUrl, googleReady, saveEvent } from './google'
import { page, spokenLine } from './page'
import { ConfirmPage, ErrorPage, MessagePage, NotFoundPage, PrivacyPage, SmsTermsPage } from './public'
import { respond } from './reply'
import { formatWhen, now, toUnix } from './time'
import { makeToken, readToken } from './tokens'
import { isTestNumber, validSignature } from './twilio'

// Customers often split a thought over several texts, so wait briefly and answer them together.
const REPLY_DELAY_MS = 4000

const app = new Hono<{ Bindings: Env }>()

app.use(
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'none'"],
      styleSrc: ["'unsafe-inline'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
    },
  }),
)

const twiml = (c: Context, inner = '') =>
  c.body(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`, 200, { 'Content-Type': 'text/xml' })
const sayAndHangUp = (c: Context, texted: boolean) => twiml(c, `<Say>${spokenLine(texted)}</Say><Hangup/>`)

app.notFound((c) => page(c, <NotFoundPage />, 404))
app.onError((e, c) => {
  if (e instanceof HTTPException) return e.getResponse()
  console.error({ message: 'request failed', path: new URL(c.req.url).pathname.split('/').slice(0, 3).join('/'), error: String(e) })
  // The caller is on the line, so say something polite instead of Twilio's error message.
  if (c.req.path === '/twilio/voice') return sayAndHangUp(c, false)
  return page(c, <ErrorPage />, 500)
})

app.get('/privacy', (c) => page(c, <PrivacyPage email={c.env.CONTACT_EMAIL} />))
app.get('/sms-terms', (c) => page(c, <SmsTermsPage email={c.env.CONTACT_EMAIL} />))

app.use('/twilio/*', async (c, next) => {
  const params = (await c.req.parseBody()) as Record<string, string>
  const token = c.env.TWILIO_AUTH_TOKEN
  const signature = c.req.header('X-Twilio-Signature')
  if (!token || !signature || !(await validSignature(token, c.req.url, params, signature))) return c.text('Forbidden', 403)
  await next()
})
app.post('/twilio/voice', async (c) => {
  const { To = '', From = '', CallSid } = (await c.req.parseBody()) as Record<string, string>
  const client = await getClientByTwilioNumber(c.env.DB, To)
  if (!client) console.warn({ message: 'call to a number no client uses', to: To })
  return sayAndHangUp(c, !!client && (await handleMissedCall(c.env, client, From, CallSid)))
})
app.post('/twilio/sms', async (c) => {
  const { To = '', From = '', Body, MessageSid, OptOutType } = (await c.req.parseBody()) as Record<string, string>
  const client = await getClientByTwilioNumber(c.env.DB, To)
  if (!client) {
    console.warn({ message: 'text to a number no client uses', to: To })
    return twiml(c)
  }
  const received = await handleInboundText(c.env, client, From, Body || '[picture]', MessageSid, OptOutType)
  if (received) {
    c.executionCtx.waitUntil(
      scheduler.wait(REPLY_DELAY_MS).then(() => respond(c.env, client, received.conversationId, received.messageId)),
    )
  }
  return twiml(c)
})
app.post('/twilio/status', async (c) => {
  const { From = '', MessageSid, MessageStatus, ErrorCode } = (await c.req.parseBody()) as Record<string, string>
  if (MessageStatus === 'failed' || MessageStatus === 'undelivered') {
    const client = await getClientByTwilioNumber(c.env.DB, From)
    if (client) await handleDeliveryFailure(c.env, client, MessageSid, Number(ErrorCode) || 0)
  }
  return c.body(null, 204)
})

app.use('/confirm/*', csrf(), async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})
type Notice = { text: string; bad?: boolean }
async function confirmPage(c: Context<{ Bindings: Env }>, client: Client, id: string, notice?: Notice, typed?: string) {
  const conversation = (await getConversation(c.env.DB, id))!
  const bookedAt = await c.env.DB.prepare('SELECT start_at FROM bookings WHERE conversation_id = ?').bind(id).first<number>('start_at')
  const thread = (await getMessages(c.env.DB, conversation.id)).map((message) => ({
    type: 'message' as const,
    at: message.created_at,
    message,
  }))
  return page(c, <ConfirmPage {...{ client, conversation, thread, bookedAt, notice, typed }} now={now()} />, notice?.bad ? 400 : 200)
}
const openConfirm = async (c: Context<{ Bindings: Env }>): Promise<{ conversation: Conversation; client: Client } | null> => {
  const id = await readToken(c.env, 'confirm', c.req.param('token')!)
  const conversation = id && (await getConversation(c.env.DB, id))
  return conversation ? { conversation, client: (await getClient(c.env.DB, String(conversation.client_id)))! } : null
}
const expired = (c: Context) =>
  page(c, <MessagePage title="This link has expired">Links in alerts work for 72 hours. You can still call the customer from the number in the alert.</MessagePage>, 410)

app.get('/confirm/:token', async (c) => {
  const found = await openConfirm(c)
  return found ? confirmPage(c, found.client, String(found.conversation.id)) : expired(c)
})
app.post('/confirm/:token', async (c) => {
  const found = await openConfirm(c)
  if (!found) return expired(c)
  const { client, conversation } = found
  const id = String(conversation.id)
  const typed = String((await c.req.parseBody()).when ?? '')
  const [, date, time] = typed.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/) ?? []
  const start = date ? toUnix(date, time, client.timezone) : NaN
  if (!(start > now())) return confirmPage(c, client, id, { text: 'Pick a date and time in the future.', bad: true }, typed)
  const end = start + client.job_length_minutes * 60

  const before = await c.env.DB.prepare('SELECT 1 FROM bookings WHERE conversation_id = ?').bind(id).first()
  // Unchanged times change no rows, so a double tap doesn't text the customer twice.
  const saved = await c.env.DB.prepare(
    `INSERT INTO bookings (client_id, conversation_id, start_at, end_at, confirmed_by_owner_at) VALUES (?, ?, ?, ?, unixepoch())
     ON CONFLICT (conversation_id) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at,
       confirmed_by_owner_at = excluded.confirmed_by_owner_at WHERE start_at <> excluded.start_at`,
  )
    .bind(client.id, id, start, end)
    .run()
  const when = formatWhen(start, client.timezone)
  if (!saved.meta.changes) return confirmPage(c, client, id, { text: `Already booked for ${when}. The customer has been told.` })
  await c.env.DB.prepare("UPDATE conversations SET status = 'booked', next_followup_at = NULL WHERE id = ? AND status <> 'opted_out'")
    .bind(id)
    .run()

  let note = ''
  if (client.google_tokens && googleReady(c.env) && !isTestNumber(conversation.customer_number)) {
    try {
      const eventId = await saveEvent(c.env, client, conversation, start, end)
      await c.env.DB.prepare('UPDATE bookings SET google_event_id = ? WHERE conversation_id = ?').bind(eventId, id).run()
    } catch (e) {
      console.error({ message: 'calendar save failed', conversation: conversation.id, error: String(e) })
      note = ' It could not be added to your Google Calendar, so please add it yourself.'
    }
  }

  const text = `${client.business_name}: your visit is ${before ? 'now set' : 'confirmed'} for ${when}. If anything changes, reply here or call ${formatPhone(client.business_phone)}.`
  const sent = await textCustomer(c.env, client, conversation, text).catch((e) => {
    console.error({ message: 'confirmation text failed', conversation: conversation.id, error: String(e) })
    return false
  })
  return confirmPage(
    c,
    client,
    id,
    sent
      ? { text: `Booked for ${when}. We've texted the customer.${note}` }
      : { text: `Booked for ${when}, but the customer could not be texted. Please call them.${note}`, bad: true },
  )
})

app.get('/google/connect/:token', async (c) => {
  const id = await readToken(c.env, 'google', c.req.param('token'))
  if (!id || !googleReady(c.env)) return expiredGoogle(c)
  return c.redirect(consentUrl(c.env, await makeToken(c.env, 'google', Number(id))))
})
const expiredGoogle = (c: Context) =>
  page(c, <MessagePage title="This link has expired">Ask Jenisys for a new link to connect your calendar.</MessagePage>, 410)
app.get('/google/callback', async (c) => {
  const id = await readToken(c.env, 'google', c.req.query('state') ?? '')
  if (!id) return expiredGoogle(c)
  const code = c.req.query('code')
  const error = code ? await connect(c.env, id, code) : 'Access was not granted. Open the link again if you change your mind.'
  return error
    ? page(c, <MessagePage title="Calendar not connected">{error}</MessagePage>, 400)
    : page(c, <MessagePage title="Calendar connected">Customers can now be offered your open times. You can close this page.</MessagePage>)
})

app.route('/admin', admin)

export default {
  fetch: app.fetch,
  scheduled: (_event, env) => runCron(env),
} satisfies ExportedHandler<Env>

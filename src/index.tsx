import { type Context, Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { html } from 'hono/html'
import { secureHeaders } from 'hono/secure-headers'
import type { JSX } from 'hono/jsx/jsx-runtime'
import { login, logout, requireAdmin } from './auth'
import {
  CHECKLIST,
  type Form,
  NEW_CLIENT,
  getClient,
  getClientByTwilioNumber,
  listClients,
  parseClient,
  saveClient,
  toForm,
} from './clients'
import {
  type Conversation,
  getMessages,
  handleInboundText,
  handleMissedCall,
  latestConversation,
  textCustomer,
} from './conversations'
import { isSimulating, validSignature } from './twilio'
import {
  ClientPage,
  ClientsPage,
  ConversationPage,
  ConversationsPage,
  LoginPage,
  NewClientPage,
  PrivacyPage,
  SimulatePage,
  SmsTermsPage,
} from './views'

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

const page = (c: Context, body: JSX.Element, status: 200 | 400 | 401 | 409 | 429 | 502 = 200) =>
  c.html(html`<!doctype html>${body}`, status)

app.get('/privacy', (c) => page(c, <PrivacyPage email={c.env.CONTACT_EMAIL} />))
app.get('/sms-terms', (c) => page(c, <SmsTermsPage email={c.env.CONTACT_EMAIL} />))

const spokenLine = (texted: boolean) =>
  texted ? "Sorry we missed your call. We're texting you right now." : 'Sorry we missed your call. Please try us again later.'

app.use('/twilio/*', async (c, next) => {
  const params = (await c.req.parseBody()) as Record<string, string>
  const token = c.env.TWILIO_AUTH_TOKEN
  const signature = c.req.header('X-Twilio-Signature')
  if (!token || !signature || !(await validSignature(token, c.req.url, params, signature))) return c.text('Forbidden', 403)
  await next()
})
const twiml = (c: Context, inner = '') =>
  c.body(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`, 200, { 'Content-Type': 'text/xml' })

app.post('/twilio/voice', async (c) => {
  const { To, From = '', CallSid } = (await c.req.parseBody()) as Record<string, string>
  const client = await getClientByTwilioNumber(c.env.DB, To)
  if (!client) console.warn({ message: 'call to a number no client uses', to: To })
  const texted = !!client && (await handleMissedCall(c.env, client, From, CallSid))
  return twiml(c, `<Say>${spokenLine(texted)}</Say><Hangup/>`)
})
app.post('/twilio/sms', async (c) => {
  const { To, From, Body, MessageSid, OptOutType } = (await c.req.parseBody()) as Record<string, string>
  const client = await getClientByTwilioNumber(c.env.DB, To)
  if (client) await handleInboundText(c.env, client, From, Body || '[picture]', MessageSid, OptOutType)
  else console.warn({ message: 'text to a number no client uses', to: To })
  return twiml(c)
})

app.use('/admin/*', csrf(), requireAdmin)

app.get('/admin/login', (c) => page(c, <LoginPage />))
app.post('/admin/login', async (c) => {
  const { password } = await c.req.parseBody()
  const failed = await login(c, String(password ?? ''))
  return failed ? page(c, <LoginPage error={failed.error} />, failed.status) : c.redirect('/admin')
})
app.post('/admin/logout', (c) => {
  logout(c)
  return c.redirect('/admin/login')
})

app.get('/admin', async (c) => page(c, <ClientsPage clients={await listClients(c.env.DB)} simulating={isSimulating(c.env)} />))

const TAKEN = { twilio_number: 'Another client already uses this number.' }

app.get('/admin/clients/new', (c) => page(c, <NewClientPage form={NEW_CLIENT} errors={{}} />))
app.post('/admin/clients/new', async (c) => {
  const form = (await c.req.parseBody()) as Form
  const { client, errors } = parseClient(form)
  if (Object.keys(errors).length) return page(c, <NewClientPage form={form} errors={errors} />, 400)
  const id = await saveClient(c.env.DB, client)
  return id ? c.redirect(`/admin/clients/${id}`) : page(c, <NewClientPage form={form} errors={TAKEN} />, 409)
})

app.get('/admin/clients/:id{[0-9]+}', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  return client ? page(c, <ClientPage client={client} form={toForm(client)} errors={{}} origin={new URL(c.req.url).origin} />) : c.notFound()
})
app.post('/admin/clients/:id{[0-9]+}', async (c) => {
  const id = c.req.param('id')
  const current = await getClient(c.env.DB, id)
  if (!current) return c.notFound()
  const form = (await c.req.parseBody()) as Form
  const { client, errors } = parseClient(form)
  if (Object.keys(errors).length) return page(c, <ClientPage client={current} form={form} errors={errors} />, 400)
  return (await saveClient(c.env.DB, client, id))
    ? c.redirect(`/admin/clients/${id}`)
    : page(c, <ClientPage client={current} form={form} errors={TAKEN} />, 409)
})

app.post('/admin/clients/:id{[0-9]+}/:action{pause|resume}', async (c) => {
  const { id, action } = c.req.param()
  await c.env.DB.prepare('UPDATE clients SET active = ? WHERE id = ?').bind(action === 'resume' ? 1 : 0, id).run()
  return c.redirect(`/admin/clients/${id}`)
})

app.post('/admin/clients/:id{[0-9]+}/checklist', async (c) => {
  const id = c.req.param('id')
  const ticked = (await c.req.formData()).getAll('done')
  const done = Object.keys(CHECKLIST).filter((key) => ticked.includes(key))
  await c.env.DB.prepare('UPDATE clients SET checklist = ? WHERE id = ?').bind(JSON.stringify(done), id).run()
  return c.redirect(`/admin/clients/${id}`)
})

app.post('/admin/clients/:id{[0-9]+}/delete', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  if (!client) return c.notFound()
  try {
    await c.env.DB.prepare('DELETE FROM clients WHERE id = ?').bind(client.id).run()
  } catch (e) {
    if (!String(e).includes('FOREIGN KEY constraint failed')) throw e
    const notice = 'This client has calls or conversations, so it was not deleted. Pause it instead.'
    return page(c, <ClientPage client={client} form={toForm(client)} errors={{}} notice={notice} />, 409)
  }
  return c.redirect('/admin')
})

app.get('/admin/clients/:id{[0-9]+}/conversations', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  if (!client) return c.notFound()
  // shortcut: newest 200 only, add paging when a client passes that
  const { results } = await c.env.DB.prepare('SELECT * FROM conversations WHERE client_id = ? ORDER BY id DESC LIMIT 200')
    .bind(client.id)
    .all<Conversation>()
  return page(c, <ConversationsPage client={client} conversations={results} />)
})

const loadConversation = async (db: D1Database, id: string) => {
  const conversation = await db.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first<Conversation>()
  return conversation && { conversation, client: (await getClient(db, String(conversation.client_id)))! }
}
app.get('/admin/conversations/:id{[0-9]+}', async (c) => {
  const found = await loadConversation(c.env.DB, c.req.param('id'))
  if (!found) return c.notFound()
  return page(c, <ConversationPage {...found} messages={await getMessages(c.env.DB, found.conversation.id)} />)
})
app.post('/admin/conversations/:id{[0-9]+}', async (c) => {
  const found = await loadConversation(c.env.DB, c.req.param('id'))
  if (!found) return c.notFound()
  const body = String((await c.req.parseBody()).body ?? '').trim()
  const fail = async (error: string, status: 400 | 409 | 502) => {
    const messages = await getMessages(c.env.DB, found.conversation.id)
    return page(c, <ConversationPage {...found} messages={messages} draft={body} error={error} />, status)
  }
  if (!body || body.length > 1600) return fail('Write between 1 and 1,600 characters.', 400)
  try {
    const sent = await textCustomer(c.env, found.client, found.conversation, body)
    if (!sent) return fail('Not sent: this customer opted out.', 409)
  } catch (e) {
    return fail(`Not sent. ${e instanceof Error ? e.message : e}`, 502)
  }
  return c.redirect(`/admin/conversations/${found.conversation.id}`)
})

/** Reads the simulator's client and made-up caller. The number is always in the 555-01XX test range. */
const simulated = async (c: Context<{ Bindings: Env }>, input: Record<string, unknown>) => {
  const line = /^1\d\d$/.test(String(input.line)) ? String(input.line) : '100'
  return { client: await getClient(c.env.DB, String(input.client ?? '')), line, number: `+12125550${line}` }
}
app.get('/admin/simulate', async (c) => {
  const { client, line, number } = await simulated(c, c.req.query())
  const conversation = client && (await latestConversation(c.env.DB, client.id, number))
  const messages = conversation ? await getMessages(c.env.DB, conversation.id) : []
  const called = c.req.query('texted')
  const heard = called && spokenLine(called === '1')
  return page(c, <SimulatePage {...{ client, line, number, messages, heard }} clients={await listClients(c.env.DB)} />)
})
app.post('/admin/simulate/call', async (c) => {
  const { client, line, number } = await simulated(c, await c.req.parseBody())
  if (!client) return c.notFound()
  const texted = await handleMissedCall(c.env, client, number, `SIM${crypto.randomUUID()}`)
  return c.redirect(`/admin/simulate?client=${client.id}&line=${line}&texted=${texted ? 1 : 0}`)
})
app.post('/admin/simulate/text', async (c) => {
  const input = await c.req.parseBody()
  const { client, line, number } = await simulated(c, input)
  if (!client) return c.notFound()
  const body = String(input.body ?? '').trim()
  if (body) await handleInboundText(c.env, client, number, body, `SIM${crypto.randomUUID()}`)
  return c.redirect(`/admin/simulate?client=${client.id}&line=${line}`)
})

export default app

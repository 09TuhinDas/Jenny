import { type Context, Hono } from 'hono'
import { csrf } from 'hono/csrf'
import type { Alert } from './alerts'
import { login, logout, requireAdmin } from './auth'
import { CHECKLIST, type Client, type Form, NEW_CLIENT, getClient, listClients, parseClient, saveClient, toForm } from './clients'
import {
  type Conversation,
  getConversation,
  getMessages,
  handleInboundText,
  handleMissedCall,
  latestConversation,
  textCustomer,
} from './conversations'
import { NOT_A_TEST, followUp, sendReport } from './cron'
import { disconnect, googleReady } from './google'
import { page, spokenLine } from './page'
import { respond } from './reply'
import { makeToken } from './tokens'
import { isSimulating } from './twilio'
import {
  ClientPage,
  type ClientRow,
  ClientsPage,
  ConversationPage,
  ConversationsPage,
  LoginPage,
  NewClientPage,
  type Problem,
  type SetupItem,
  SetupPage,
  SimulatePage,
  type ThreadItem,
} from './views'

type App = { Bindings: Env }
export const admin = new Hono<App>()

admin.use('*', csrf(), requireAdmin)

admin.get('/login', (c) => page(c, <LoginPage />))
admin.post('/login', async (c) => {
  const { password } = await c.req.parseBody()
  const failed = await login(c, String(password ?? ''))
  return failed ? page(c, <LoginPage error={failed.error} />, failed.status) : c.redirect('/admin')
})
admin.post('/logout', (c) => {
  logout(c)
  return c.redirect('/admin/login')
})

const WEEK = 'unixepoch() - 7 * 86400'

async function findProblems(env: Env): Promise<Problem[]> {
  const [alerts, undelivered, scripted, calendars] = await env.DB.batch<{ id: number; name: string; n: number; error: string }>([
    env.DB.prepare(
      `SELECT c.id, cl.business_name AS name, a.error FROM alerts a JOIN conversations c ON c.id = a.conversation_id
       JOIN clients cl ON cl.id = c.client_id WHERE a.created_at > ${WEEK} AND a.error IS NOT NULL ORDER BY a.id DESC LIMIT 5`,
    ),
    env.DB.prepare(
      `SELECT c.id, cl.business_name AS name, m.error_code AS n FROM messages m JOIN conversations c ON c.id = m.conversation_id
       JOIN clients cl ON cl.id = c.client_id WHERE m.created_at > ${WEEK} AND m.error_code IS NOT NULL ORDER BY m.id DESC LIMIT 5`,
    ),
    env.DB.prepare(`SELECT count(*) AS n FROM messages WHERE created_at > ${WEEK} AND provider = 'script'`),
    env.DB.prepare("SELECT id, business_name AS name FROM clients WHERE booking_mode = 'calendar' AND google_tokens IS NULL"),
  ])
  const chat = (id: number) => `/admin/conversations/${id}`
  const script = scripted.results[0].n
  return [
    ...alerts.results.map((r) => ({ text: `${r.name}: an owner alert didn't fully go out. ${r.error}`, href: chat(r.id) })),
    ...undelivered.results.map((r) => ({ text: `${r.name}: a text was not delivered (Twilio error ${r.n}).`, href: chat(r.id) })),
    ...calendars.results.map((r) => ({
      text: `${r.name}: Google Calendar is not connected, so the owner confirms visits instead.`,
      href: `/admin/clients/${r.id}`,
    })),
    ...(script
      ? [{ text: `The backup script answered ${script} ${script === 1 ? 'time' : 'times'} because the AI was unavailable. Check the Groq key and its daily limit.` }]
      : []),
  ]
}

admin.get('/', async (c) => {
  const simulating = isSimulating(c.env)
  const real = (column: string) => (simulating ? '1' : NOT_A_TEST(column))
  const { results } = await c.env.DB.prepare(
    `SELECT cl.*,
      (SELECT count(*) FROM calls WHERE client_id = cl.id AND created_at > ${WEEK} AND ${real('from_number')}) AS calls,
      (SELECT count(DISTINCT customer_number) FROM conversations
        WHERE client_id = cl.id AND last_inbound_at > ${WEEK} AND ${real('customer_number')}) AS replied,
      (SELECT count(*) FROM bookings b JOIN conversations c ON c.id = b.conversation_id
        WHERE b.client_id = cl.id AND b.created_at > ${WEEK} AND ${real('c.customer_number')}) AS booked
     FROM clients cl ORDER BY business_name`,
  ).all<ClientRow>()
  return page(c, <ClientsPage clients={results} simulating={simulating} problems={await findProblems(c.env)} />)
})

admin.get('/setup', (c) => {
  const env = c.env
  const site = (href: string, text: string) => <a href={href}>{text}</a>
  const items: SetupItem[] = [
    { name: 'APP_URL', ok: env.APP_URL === new URL(c.req.url).origin, needed: 'Links in alerts, delivery tracking', where: 'The address in your browser now, without anything after the domain' },
    { name: 'GROQ_API_KEY', ok: !!env.GROQ_API_KEY, needed: 'The assistant. Without it, a fixed script asks the questions', where: site('https://console.groq.com/keys', 'Groq console, API keys') },
    { name: 'TWILIO_ACCOUNT_SID', ok: !!env.TWILIO_ACCOUNT_SID, needed: 'Sending texts', where: site('https://console.twilio.com', 'Twilio console home') },
    { name: 'TWILIO_AUTH_TOKEN', ok: !!env.TWILIO_AUTH_TOKEN, needed: 'Sending texts, checking webhooks', where: site('https://console.twilio.com', 'Twilio console home') },
    { name: 'RESEND_API_KEY', ok: !!env.RESEND_API_KEY, needed: 'Alert emails and weekly reports', where: site('https://resend.com/api-keys', 'Resend, API keys') },
    { name: 'ADMIN_EMAIL', ok: !!env.ADMIN_EMAIL, needed: 'Your copy of weekly reports, and test reports', where: 'Your own email address' },
    { name: 'GOOGLE_CLIENT_ID', ok: !!env.GOOGLE_CLIENT_ID, needed: 'Calendar booking (optional)', where: site('https://console.cloud.google.com/apis/credentials', 'Google Cloud, Credentials') },
    { name: 'GOOGLE_CLIENT_SECRET', ok: !!env.GOOGLE_CLIENT_SECRET, needed: 'Calendar booking (optional)', where: site('https://console.cloud.google.com/apis/credentials', 'Google Cloud, Credentials') },
    { name: 'TOKEN_ENC_KEY', ok: !!env.TOKEN_ENC_KEY, needed: 'Calendar booking (optional)', where: 'A random key you generate. See the README' },
  ]
  return page(c, <SetupPage items={items} simulating={isSimulating(env)} />)
})

const TAKEN = { twilio_number: 'Another client already uses this number.' }

admin.get('/clients/new', (c) => page(c, <NewClientPage form={NEW_CLIENT} errors={{}} />))
admin.post('/clients/new', async (c) => {
  const form = (await c.req.parseBody()) as Form
  const { client, errors } = parseClient(form)
  if (Object.keys(errors).length) return page(c, <NewClientPage form={form} errors={errors} />, 400)
  const id = await saveClient(c.env.DB, client)
  return id ? c.redirect(`/admin/clients/${id}`) : page(c, <NewClientPage form={form} errors={TAKEN} />, 409)
})

type ClientView = { form?: Form; errors?: Form; notice?: { text: string; bad?: boolean }; status?: 200 | 400 | 409 | 502 }
async function clientPage(c: Context<App>, client: Client, { form, errors = {}, notice, status }: ClientView = {}) {
  const calendar = {
    ready: googleReady(c.env),
    link: `${c.env.APP_URL}/google/connect/${await makeToken(c.env, 'google', client.id)}`,
  }
  return page(c, <ClientPage {...{ client, errors, notice, calendar }} appUrl={c.env.APP_URL} form={form ?? toForm(client)} />, status)
}

admin.get('/clients/:id{[0-9]+}', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  if (!client) return c.notFound()
  return clientPage(c, client, c.req.query('saved') === '1' ? { notice: { text: 'Saved.' } } : {})
})
admin.post('/clients/:id{[0-9]+}', async (c) => {
  const id = c.req.param('id')
  const current = await getClient(c.env.DB, id)
  if (!current) return c.notFound()
  const form = (await c.req.parseBody()) as Form
  const { client, errors } = parseClient(form)
  if (Object.keys(errors).length) return clientPage(c, current, { form, errors, status: 400 })
  if (!(await saveClient(c.env.DB, client, id))) return clientPage(c, current, { form, errors: TAKEN, status: 409 })
  return c.redirect(`/admin/clients/${id}?saved=1`)
})

admin.post('/clients/:id{[0-9]+}/:action{pause|resume}', async (c) => {
  const { id, action } = c.req.param()
  await c.env.DB.prepare('UPDATE clients SET active = ? WHERE id = ?').bind(action === 'resume' ? 1 : 0, id).run()
  return c.redirect(`/admin/clients/${id}`)
})

admin.post('/clients/:id{[0-9]+}/checklist', async (c) => {
  const id = c.req.param('id')
  const ticked = (await c.req.formData()).getAll('done')
  const done = Object.keys(CHECKLIST).filter((key) => ticked.includes(key))
  await c.env.DB.prepare('UPDATE clients SET checklist = ? WHERE id = ?').bind(JSON.stringify(done), id).run()
  return c.redirect(`/admin/clients/${id}?saved=1`)
})

admin.post('/clients/:id{[0-9]+}/report', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  if (!client) return c.notFound()
  const fail = (text: string) => clientPage(c, client, { notice: { text, bad: true }, status: 502 })
  if (!c.env.ADMIN_EMAIL) return fail('Report not sent. ADMIN_EMAIL is not set.')
  try {
    await sendReport(c.env, client, { to: c.env.ADMIN_EMAIL }, true)
  } catch (e) {
    return fail(`Report not sent. ${e instanceof Error ? e.message : e}`)
  }
  return clientPage(c, client, { notice: { text: `Test report sent to ${c.env.ADMIN_EMAIL}. It includes simulator data.` } })
})

admin.post('/clients/:id{[0-9]+}/google/disconnect', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  if (!client) return c.notFound()
  await disconnect(c.env, client)
  return c.redirect(`/admin/clients/${client.id}`)
})

/** Deletes everything tied to the conversations that `where` matches. */
const wipe = (db: D1Database, where: string, ...values: (string | number)[]) => {
  const run = (sql: string) => db.prepare(sql).bind(...values)
  return [
    ...['messages', 'alerts', 'bookings'].map((table) =>
      run(`DELETE FROM ${table} WHERE conversation_id IN (SELECT id FROM conversations WHERE ${where})`),
    ),
    run(`DELETE FROM conversations WHERE ${where}`),
  ]
}

admin.post('/clients/:id{[0-9]+}/delete', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  if (!client) return c.notFound()
  const refuse = (text: string) => clientPage(c, client, { notice: { text, bad: true }, status: 409 })
  if (client.active) return refuse('Not deleted. Pause the client first.')
  const typed = String((await c.req.parseBody()).confirm ?? '').trim()
  if (typed !== client.business_name) return refuse('Not deleted. The name you typed does not match.')
  await disconnect(c.env, client)
  const db = c.env.DB
  await db.batch([
    ...wipe(db, 'client_id = ?', client.id),
    db.prepare('DELETE FROM calls WHERE client_id = ?').bind(client.id),
    db.prepare('DELETE FROM opt_outs WHERE client_id = ?').bind(client.id),
    db.prepare('DELETE FROM clients WHERE id = ?').bind(client.id),
  ])
  return c.redirect('/admin')
})

admin.get('/clients/:id{[0-9]+}/conversations', async (c) => {
  const client = await getClient(c.env.DB, c.req.param('id'))
  if (!client) return c.notFound()
  // shortcut: newest 200 only, add paging when a client passes that
  const { results } = await c.env.DB.prepare('SELECT * FROM conversations WHERE client_id = ? ORDER BY id DESC LIMIT 200')
    .bind(client.id)
    .all<Conversation>()
  return page(c, <ConversationsPage client={client} conversations={results} />)
})

/** Calls, texts and owner alerts of one conversation, in order. */
async function getThread(db: D1Database, conversation: Conversation): Promise<ThreadItem[]> {
  const calls = await db
    .prepare('SELECT created_at FROM calls WHERE client_id = ? AND from_number = ? AND created_at >= ? ORDER BY id')
    .bind(conversation.client_id, conversation.customer_number, conversation.created_at - 60)
    .all<{ created_at: number }>()
  const alerts = await db.prepare('SELECT * FROM alerts WHERE conversation_id = ? ORDER BY id').bind(conversation.id).all<Alert>()
  const items: ThreadItem[] = [
    ...calls.results.map((r) => ({ type: 'call' as const, at: r.created_at })),
    ...(await getMessages(db, conversation.id)).map((message) => ({ type: 'message' as const, at: message.created_at, message })),
    ...alerts.results.map((alert) => ({ type: 'alert' as const, at: alert.created_at, alert })),
  ]
  return items.sort((a, b) => a.at - b.at)
}

const loadConversation = async (db: D1Database, id: string) => {
  const conversation = await getConversation(db, id)
  return conversation && { conversation, client: (await getClient(db, String(conversation.client_id)))! }
}
admin.get('/conversations/:id{[0-9]+}', async (c) => {
  const found = await loadConversation(c.env.DB, c.req.param('id'))
  if (!found) return c.notFound()
  return page(c, <ConversationPage {...found} thread={await getThread(c.env.DB, found.conversation)} />)
})
admin.post('/conversations/:id{[0-9]+}', async (c) => {
  const found = await loadConversation(c.env.DB, c.req.param('id'))
  if (!found) return c.notFound()
  const { conversation, client } = found
  const body = String((await c.req.parseBody()).body ?? '').trim()
  const fail = async (error: string, status: 400 | 409 | 502) =>
    page(c, <ConversationPage {...found} thread={await getThread(c.env.DB, conversation)} draft={body} error={error} />, status)
  if (!body || body.length > 1600) return fail('Write between 1 and 1,600 characters.', 400)
  try {
    if (!(await textCustomer(c.env, client, conversation, body))) return fail('Not sent: this customer opted out.', 409)
  } catch (e) {
    return fail(`Not sent. ${e instanceof Error ? e.message : e}`, 502)
  }
  // A person has taken over, so the assistant and its reminders stop.
  await c.env.DB.prepare("UPDATE conversations SET status = 'handed_off', next_followup_at = NULL WHERE id = ? AND status = 'open'")
    .bind(conversation.id)
    .run()
  return c.redirect(`/admin/conversations/${conversation.id}`)
})
admin.post('/conversations/:id{[0-9]+}/reopen', async (c) => {
  const id = c.req.param('id')
  await c.env.DB.prepare("UPDATE conversations SET status = 'open', ai_turns = 0 WHERE id = ? AND status = 'handed_off'").bind(id).run()
  return c.redirect(`/admin/conversations/${id}`)
})
admin.post('/conversations/:id{[0-9]+}/delete', async (c) => {
  const conversation = await getConversation(c.env.DB, c.req.param('id'))
  if (!conversation) return c.notFound()
  const { client_id, customer_number } = conversation
  await c.env.DB.batch([
    ...wipe(c.env.DB, 'client_id = ? AND customer_number = ?', client_id, customer_number),
    c.env.DB.prepare('DELETE FROM calls WHERE client_id = ? AND from_number = ?').bind(client_id, customer_number),
  ])
  return c.redirect(`/admin/clients/${client_id}/conversations`)
})

/** Reads the simulator's client and made-up caller. The number is always in the 555-01XX test range. */
const simulated = async (c: Context<App>, input: Record<string, unknown>) => {
  const line = /^1\d\d$/.test(String(input.line)) ? String(input.line) : '100'
  return { client: await getClient(c.env.DB, String(input.client ?? '')), line, number: `+12125550${line}` }
}
admin.get('/simulate', async (c) => {
  const { client, line, number } = await simulated(c, c.req.query())
  const conversation = client && (await latestConversation(c.env.DB, client.id, number))
  const thread = conversation ? await getThread(c.env.DB, conversation) : []
  const called = c.req.query('texted')
  const heard = called && spokenLine(called === '1')
  return page(c, <SimulatePage {...{ client, line, number, conversation, thread, heard }} clients={await listClients(c.env.DB)} />)
})
admin.post('/simulate/call', async (c) => {
  const { client, line, number } = await simulated(c, await c.req.parseBody())
  if (!client) return c.notFound()
  const texted = await handleMissedCall(c.env, client, number, `SIM${crypto.randomUUID()}`)
  return c.redirect(`/admin/simulate?client=${client.id}&line=${line}&texted=${texted ? 1 : 0}`)
})
admin.post('/simulate/text', async (c) => {
  const input = await c.req.parseBody()
  const { client, line, number } = await simulated(c, input)
  if (!client) return c.notFound()
  const body = String(input.body ?? '').trim()
  const received = body && (await handleInboundText(c.env, client, number, body, `SIM${crypto.randomUUID()}`))
  if (received) await respond(c.env, client, received.conversationId, received.messageId)
  return c.redirect(`/admin/simulate?client=${client.id}&line=${line}`)
})
admin.post('/simulate/followup', async (c) => {
  const { client, line, number } = await simulated(c, await c.req.parseBody())
  const conversation = client && (await latestConversation(c.env.DB, client.id, number))
  if (!client || !conversation) return c.notFound()
  await followUp(c.env, client, conversation)
  return c.redirect(`/admin/simulate?client=${client.id}&line=${line}`)
})

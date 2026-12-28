import { applyD1Migrations, createExecutionContext, type D1Migration, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, vi } from 'vitest'
import { type Client, NEW_CLIENT, getClient, parseClient, saveClient } from '../src/clients'
import worker from '../src/index'

export const ORIGIN = 'https://app.test'
export const OURS = '+15125550103'
export const OWNER = '+15128670101'
export const CUSTOMER = '+15128675309'

export async function resetDb() {
  await applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS)
  const tables = ['messages', 'alerts', 'bookings', 'opt_outs', 'conversations', 'calls', 'clients', 'login_attempts']
  await env.DB.batch(tables.map((t) => env.DB.prepare(`DELETE FROM ${t}`)))
}

export async function makeClient(extra: Record<string, string> = {}): Promise<Client> {
  const { client, errors } = parseClient({
    ...NEW_CLIENT,
    business_name: 'Cool Air',
    owner_name: 'Sam',
    owner_mobile: OWNER,
    owner_email: 'sam@example.com',
    business_phone: '5128670102',
    twilio_number: OURS,
    timezone: 'America/Chicago',
    avg_job_value: '400',
    ignore_numbers: '5128670104',
    ...extra,
  })
  expect(errors).toEqual({})
  return (await getClient(env.DB, String(await saveClient(env.DB, client))))!
}

let n = 0
export const nextId = () => ++n

/** Stands in for every outside service. Unknown addresses fail the test. */
export function mockServices() {
  const services = {
    twilioStatus: 201,
    resendStatus: 200,
    groqStatus: 200,
    googleFails: false,
    /** Replies the AI gives, in order. When empty, Groq returns an error and the script takes over. */
    ai: [] as unknown[],
    busy: [] as { start: string; end: string }[],
    texts: [] as { To: string; From: string; Body: string; StatusCallback: string }[],
    emails: [] as { to: string; cc?: string; subject: string; text: string; html?: string }[],
    prompts: [] as { model: string; messages: { role: string; content: string }[] }[],
    events: [] as { method: string; body: { summary: string; start: { dateTime: string } } }[],
    customerTexts: () => services.texts.filter((t) => t.To === CUSTOMER).map((t) => t.Body),
    ownerTexts: () => services.texts.filter((t) => t.To === OWNER).map((t) => t.Body),
  }
  vi.spyOn(scheduler, 'wait').mockResolvedValue(undefined)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if (url === 'https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages.json') {
      if (services.twilioStatus !== 201) return Response.json({ code: 30001 }, { status: services.twilioStatus })
      services.texts.push(Object.fromEntries(init!.body as URLSearchParams) as (typeof services.texts)[0])
      return Response.json({ sid: `SM${++n}` }, { status: 201 })
    }
    if (url === 'https://api.resend.com/emails') {
      if (services.resendStatus !== 200) return Response.json({ message: 'nope' }, { status: services.resendStatus })
      services.emails.push(JSON.parse(init!.body as string))
      return Response.json({ id: `em${++n}` })
    }
    if (url === 'https://api.groq.com/openai/v1/chat/completions') {
      services.prompts.push(JSON.parse(init!.body as string))
      if (!services.ai.length) return new Response('rate limited', { status: 429 })
      const next = services.ai.shift()
      return Response.json({ choices: [{ message: { content: typeof next === 'string' ? next : JSON.stringify(next) } }] })
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      if (services.googleFails) return Response.json({ error: 'invalid_grant' }, { status: 400 })
      const scope = 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy'
      return Response.json({ access_token: 'at', refresh_token: 'secret-refresh', scope })
    }
    if (url === 'https://oauth2.googleapis.com/revoke') return new Response(null)
    if (url === 'https://www.googleapis.com/calendar/v3/freeBusy') {
      return Response.json({ calendars: { primary: { busy: services.busy } } })
    }
    if (url.startsWith('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
      services.events.push({ method: init!.method!, body: JSON.parse(init!.body as string) })
      return Response.json({ id: 'x' })
    }
    throw new Error(`Unexpected request to ${url}`)
  })
  return services
}

/** Calls the Worker and waits for its background work too. */
export async function fetchWorker(path: string, init: RequestInit = {}) {
  const ctx = createExecutionContext()
  const res = await worker.fetch(new Request(ORIGIN + path, { redirect: 'manual', ...init }), env, ctx)
  await waitOnExecutionContext(ctx)
  return res
}

export async function sign(url: string, params: Record<string, string>) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode('12345'), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('')
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)))))
}
export const webhook = async (path: string, params: Record<string, string>, signature?: string) =>
  fetchWorker(path, {
    method: 'POST',
    body: new URLSearchParams(params),
    headers: { 'X-Twilio-Signature': signature ?? (await sign(ORIGIN + path, params)) },
  })
export const call = (From = CUSTOMER, CallSid = `CA${++n}`) => webhook('/twilio/voice', { To: OURS, From, CallSid })
export const text = (Body: string, extra: Record<string, string> = {}) =>
  webhook('/twilio/sms', { To: OURS, From: CUSTOMER, Body, MessageSid: `SMin${++n}`, ...extra })

export const conversation = () =>
  env.DB.prepare('SELECT * FROM conversations ORDER BY id DESC LIMIT 1').first<Record<string, string | number | null>>()
export const count = (table: string) => env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>('n')

/** A well-formed AI answer. */
export const aiSays = (reply: string, fields: Record<string, string> = {}, intent = 'continue', slot: number | null = null) => ({
  reply,
  intent,
  slot,
  fields: { issue: null, address: null, zip: null, name: null, urgency: null, preferred_window: null, ...fields },
})

export async function signIn() {
  const post = (path: string, body: Record<string, string>, cookie = '') =>
    fetchWorker(path, { method: 'POST', body: new URLSearchParams(body), headers: { Origin: ORIGIN, Cookie: cookie } })
  const cookie = (await post('/admin/login', { password: 'test-password' })).headers.get('Set-Cookie')!.split(';')[0]
  return {
    post: (path: string, body: Record<string, string> = {}) => post(path, body, cookie),
    get: async (path: string) => (await fetchWorker(path, { headers: { Cookie: cookie } })).text(),
  }
}

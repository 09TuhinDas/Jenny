import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NEW_CLIENT, parseClient, saveClient } from '../src/clients'
import { canText } from '../src/conversations'
import { sendSms, validSignature } from '../src/twilio'

const ORIGIN = 'https://app.test'
const OURS = '+15125550103'
const CUSTOMER = '+15128675309'
let clientId: number
let sent: { To: string; Body: string }[]
let twilioStatus = 201
let n = 0

beforeAll(() => applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS))
beforeEach(async () => {
  await env.DB.batch(
    ['messages', 'opt_outs', 'conversations', 'calls', 'clients', 'login_attempts'].map((t) =>
      env.DB.prepare(`DELETE FROM ${t}`),
    ),
  )
  const { client } = parseClient({
    ...NEW_CLIENT,
    business_name: 'Cool Air',
    owner_name: 'Sam',
    owner_mobile: '5128670101',
    owner_email: 'sam@example.com',
    business_phone: '5128670102',
    twilio_number: OURS,
    ignore_numbers: '5128670104',
  })
  clientId = (await saveClient(env.DB, client))!
  sent = []
  twilioStatus = 201
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    expect(String(url)).toBe('https://api.twilio.com/2010-04-01/Accounts/ACtest/Messages.json')
    sent.push(Object.fromEntries(init!.body as URLSearchParams) as { To: string; Body: string })
    return Response.json(twilioStatus === 201 ? { sid: `SM${++n}` } : { code: 30001 }, { status: twilioStatus })
  })
})
afterEach(() => vi.restoreAllMocks())

async function sign(url: string, params: Record<string, string>) {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode('12345'), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign'])
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('')
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(data)))))
}
async function webhook(path: string, params: Record<string, string>, signature?: string) {
  const url = ORIGIN + path
  return exports.default.fetch(
    new Request(url, {
      method: 'POST',
      body: new URLSearchParams(params),
      headers: { 'X-Twilio-Signature': signature ?? (await sign(url, params)) },
    }),
  )
}
const call = (From = CUSTOMER, CallSid = `CA${++n}`) => webhook('/twilio/voice', { To: OURS, From, CallSid })
const text = (Body: string, extra: Record<string, string> = {}) =>
  webhook('/twilio/sms', { To: OURS, From: CUSTOMER, Body, MessageSid: `SMin${++n}`, ...extra })
const count = (table: string) => env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first('n')

describe('signatures', () => {
  it('matches the known Twilio example', async () => {
    const url = 'https://mycompany.com/myapp.php?foo=1&bar=2'
    const params = {
      CallSid: 'CA1234567890ABCDE',
      Caller: '+14158675309',
      Digits: '1234',
      From: '+14158675309',
      To: '+18005551212',
    }
    expect(await validSignature('12345', url, params, 'RSOYDt4T1cUTdK1PDd93/VVr8B8=')).toBe(true)
    expect(await validSignature('12345', url, { ...params, Digits: '9' }, 'RSOYDt4T1cUTdK1PDd93/VVr8B8=')).toBe(false)
  })

  it('rejects unsigned and badly signed webhooks', async () => {
    const params = { To: OURS, From: CUSTOMER, CallSid: 'CA1', Body: 'STOP', MessageSid: 'SM1' }
    for (const path of ['/twilio/voice', '/twilio/sms']) {
      for (const bad of ['', 'not base64!', await sign(ORIGIN + path, { ...params, From: '+15550000000' })]) {
        expect((await webhook(path, params, bad)).status).toBe(403)
      }
    }
    expect(await count('calls')).toBe(0)
    expect(await count('messages')).toBe(0)
  })
})

describe('missed calls', () => {
  it('texts the caller, says so, and saves both', async () => {
    const res = await call()
    expect(res.headers.get('Content-Type')).toContain('text/xml')
    expect(await res.text()).toContain("We're texting you right now")
    expect(sent).toMatchObject([{ To: CUSTOMER, From: OURS, Body: expect.stringContaining('this is Cool Air') }])
    expect(await count('calls')).toBe(1)
    expect(await count('messages')).toBe(1)
  })

  it('sends once when Twilio retries, and once per 12 hours', async () => {
    await call(CUSTOMER, 'CAsame')
    await call(CUSTOMER, 'CAsame')
    expect(await count('calls')).toBe(1)
    await call()
    expect(sent).toHaveLength(1)
    await env.DB.prepare('UPDATE messages SET created_at = created_at - 12 * 3600 - 1').run()
    await call()
    expect(sent).toHaveLength(2)
  })

  it('skips callers it must not text, and does not claim to be texting them', async () => {
    for (const from of ['anonymous', '+7378742833', '+442079460958', '+18765550123', '+15128670104', '+15128670102']) {
      expect(await (await call(from)).text()).not.toContain('texting')
    }
    await env.DB.prepare('UPDATE clients SET active = 0').run()
    await call()
    expect(sent).toHaveLength(0)
    expect(await count('calls')).toBe(7)
  })

  it('does not claim a text was sent when Twilio refuses it, and tries again on the next call', async () => {
    twilioStatus = 400
    expect(await (await call()).text()).not.toContain('texting')
    twilioStatus = 201
    expect(await (await call()).text()).toContain('texting')
  })

  it('knows which numbers are in the US or Canada', () => {
    expect(canText('+14165551234')).toBe(true)
    expect(canText('+18765551234')).toBe(false)
  })
})

describe('incoming texts', () => {
  it('adds a reply to the existing conversation once', async () => {
    await call()
    await text('No heat', { MessageSid: 'SMsame' })
    await text('No heat', { MessageSid: 'SMsame' })
    expect(await count('conversations')).toBe(1)
    expect(await count('messages')).toBe(2)
  })

  it('stops after STOP and resumes after START', async () => {
    await call()
    await text(' stop ')
    expect(await env.DB.prepare('SELECT status FROM conversations').first('status')).toBe('opted_out')
    await env.DB.prepare('UPDATE messages SET created_at = 0').run()
    await call()
    await text('HELP')
    expect(sent).toHaveLength(1)
    await text('START')
    expect(await env.DB.prepare('SELECT status FROM conversations').first('status')).toBe('open')
    await call()
    expect(sent).toHaveLength(2)
  })

  it('does not treat a sentence containing "cancel" as an opt-out', async () => {
    await text('Can I cancel my visit?')
    expect(await count('opt_outs')).toBe(0)
  })

  it('answers HELP unless Twilio already did', async () => {
    await text('help')
    expect(sent[0].Body).toBe('Cool Air: reply STOP to opt out. For help call +15128670102.')
    await text('help', { OptOutType: 'HELP' })
    expect(sent).toHaveLength(1)
  })
})

describe('sendSms', () => {
  it('sends nothing in simulate mode or to a test number', async () => {
    await sendSms({ ...env, SIMULATE: 'true' } as Env, OURS, CUSTOMER, 'hi')
    await sendSms(env, OURS, '+12125550100', 'hi')
    expect(sent).toHaveLength(0)
  })
})

describe('admin', () => {
  const admin = async () => {
    const post = (path: string, body: Record<string, string>, cookie = '') =>
      exports.default.fetch(
        new Request(ORIGIN + path, {
          method: 'POST',
          redirect: 'manual',
          body: new URLSearchParams(body),
          headers: { Origin: ORIGIN, Cookie: cookie },
        }),
      )
    const cookie = (await post('/admin/login', { password: 'test-password' })).headers.get('Set-Cookie')!.split(';')[0]
    return {
      post: (path: string, body: Record<string, string>) => post(path, body, cookie),
      get: async (path: string) =>
        (await exports.default.fetch(new Request(ORIGIN + path, { headers: { Cookie: cookie } }))).text(),
    }
  }

  it('runs the whole flow in the simulator without sending', async () => {
    const { post, get } = await admin()
    const who = { client: String(clientId), line: '123' }
    const page = await get((await post('/admin/simulate/call', who)).headers.get('Location')!)
    expect(page).toContain('texting you right now')
    expect(page).toContain('this is Cool Air')
    await post('/admin/simulate/text', { ...who, body: '<b>No heat</b>' })
    expect(await get(`/admin/simulate?client=${clientId}&line=123`)).toContain('&lt;b&gt;No heat&lt;/b&gt;')
    expect(await get(`/admin/clients/${clientId}/conversations`)).toContain('+12125550123')
    expect(sent).toHaveLength(0)
  })

  it('sends a manual text, but not to someone who opted out', async () => {
    const { post, get } = await admin()
    await call()
    const url = `/admin/conversations/${await env.DB.prepare('SELECT id FROM conversations').first('id')}`
    expect((await post(url, { body: 'Hi, Sam here' })).status).toBe(302)
    expect(sent[1].Body).toBe('Hi, Sam here')
    expect(await get(url)).toContain('Hi, Sam here')
    twilioStatus = 400
    const refused = await post(url, { body: 'Again' })
    expect(refused.status).toBe(502)
    expect(await refused.text()).toContain('Not sent. Twilio refused')
    await text('STOP')
    expect((await post(url, { body: 'Hello?' })).status).toBe(409)
  })
})

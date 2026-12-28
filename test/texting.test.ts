import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Client } from '../src/clients'
import { canText } from '../src/conversations'
import { sendSms, validSignature } from '../src/twilio'
import { CUSTOMER, ORIGIN, OURS, OWNER, call, conversation, count, makeClient, mockServices, resetDb, sign, signIn, text, webhook } from './helpers'

let services: ReturnType<typeof mockServices>
let client: Client
beforeEach(async () => {
  await resetDb()
  client = await makeClient()
  services = mockServices()
})
afterEach(() => vi.restoreAllMocks())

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
    for (const path of ['/twilio/voice', '/twilio/sms', '/twilio/status']) {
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
    expect(services.texts).toMatchObject([
      { To: CUSTOMER, From: OURS, Body: expect.stringContaining('this is Cool Air'), StatusCallback: `${ORIGIN}/twilio/status` },
    ])
    expect(await count('calls')).toBe(1)
  })

  it('sends once when Twilio retries, and once per 12 hours', async () => {
    await call(CUSTOMER, 'CAsame')
    await call(CUSTOMER, 'CAsame')
    expect(await count('calls')).toBe(1)
    await call()
    expect(services.texts).toHaveLength(1)
    await env.DB.prepare('UPDATE messages SET created_at = created_at - 12 * 3600 - 1').run()
    await call()
    expect(services.texts).toHaveLength(2)
    const { results } = await env.DB.prepare('SELECT status FROM conversations ORDER BY id').all()
    expect(results.map((r) => r.status)).toEqual(['closed', 'open'])
  })

  it('skips callers it must not text, and does not claim to be texting them', async () => {
    for (const from of ['anonymous', '+7378742833', '+442079460958', '+18765550123', '+15128670104', '+15128670102']) {
      expect(await (await call(from)).text()).not.toContain('texting')
    }
    await env.DB.prepare('UPDATE clients SET active = 0').run()
    await call()
    expect(services.texts).toHaveLength(0)
    expect(await count('calls')).toBe(7)
  })

  it('tells the owner to call when Twilio refuses the text', async () => {
    services.twilioStatus = 400
    expect(await (await call()).text()).not.toContain('texting')
    expect(services.emails[0].subject).toContain("our text didn't go through")
    expect((await conversation())!.status).toBe('handed_off')
  })

  it('tells the owner once when the carrier rejects the text later, for example on a landline', async () => {
    await call()
    const MessageSid = (await env.DB.prepare('SELECT twilio_sid FROM messages').first<string>('twilio_sid'))!
    const failed = { MessageSid, MessageStatus: 'undelivered', ErrorCode: '30006', From: OURS, To: CUSTOMER }
    expect((await webhook('/twilio/status', { ...failed, MessageStatus: 'delivered' })).status).toBe(204)
    expect(services.ownerTexts()).toHaveLength(0)
    await webhook('/twilio/status', failed)
    await webhook('/twilio/status', failed)
    expect(services.ownerTexts()).toHaveLength(1)
    expect(await env.DB.prepare('SELECT error_code FROM messages').first('error_code')).toBe(30006)
  })

  it('knows which numbers are in the US or Canada', () => {
    expect(canText('+14165551234')).toBe(true)
    expect(canText('+18765551234')).toBe(false)
  })
})

describe('incoming texts', () => {
  it('saves and answers a retried text once', async () => {
    await call()
    await text('No heat', { MessageSid: 'SMsame' })
    await text('No heat', { MessageSid: 'SMsame' })
    expect(await count('conversations')).toBe(1)
    expect(services.customerTexts()).toHaveLength(2)
  })

  it('stops after STOP and resumes after START', async () => {
    await call()
    await text(' stop ')
    expect(await conversation()).toMatchObject({ status: 'opted_out', next_followup_at: null })
    await env.DB.prepare('UPDATE messages SET created_at = 0').run()
    await call()
    await text('HELP')
    await text('hello?')
    expect(services.texts).toHaveLength(1)
    await text('START')
    expect((await conversation())!.status).toBe('open')
    await call()
    expect(services.texts).toHaveLength(2)
  })

  it('does not treat a sentence containing "cancel" as an opt-out', async () => {
    await text('Can I cancel my visit?')
    expect(await count('opt_outs')).toBe(0)
  })

  it('answers HELP unless Twilio already did', async () => {
    await text('help')
    expect(services.texts[0].Body).toBe('Cool Air: reply STOP to opt out. For help call (512) 867-0102.')
    await text('help', { OptOutType: 'HELP' })
    expect(services.texts).toHaveLength(1)
  })

  it('ignores staff, short codes, and an owner replying to an alert', async () => {
    for (const From of ['+15128670104', '72975', OWNER]) await text('ok thanks, calling now', { From })
    expect(await count('conversations')).toBe(0)
    expect(services.texts).toHaveLength(0)
  })
})

describe('sendSms', () => {
  it('sends nothing in simulate mode or to a test number', async () => {
    await sendSms({ ...env, SIMULATE: 'true' } as unknown as Env, OURS, CUSTOMER, 'hi')
    await sendSms(env, OURS, '+12125550100', 'hi')
    expect(services.texts).toHaveLength(0)
  })
})

describe('admin', () => {
  it('sends a manual text, which stops the assistant until it is handed back', async () => {
    const { post, get } = await signIn()
    await call()
    const url = `/admin/conversations/${(await conversation())!.id}`
    expect((await post(url, { body: 'Hi, Sam here' })).status).toBe(302)
    expect(services.texts[1].Body).toBe('Hi, Sam here')
    expect(await get(url)).toContain('Hi, Sam here')
    expect(await conversation()).toMatchObject({ status: 'handed_off', next_followup_at: null })
    await post(`${url}/reopen`)
    expect((await conversation())!.status).toBe('open')

    services.twilioStatus = 400
    const refused = await post(url, { body: 'Again' })
    expect(refused.status).toBe(502)
    expect(await refused.text()).toContain('Not sent. Twilio refused')
    await text('STOP')
    expect((await post(url, { body: 'Hello?' })).status).toBe(409)
  })

  it('deletes a customer but remembers their opt-out', async () => {
    const { post } = await signIn()
    await call()
    await text('No heat')
    await text('STOP')
    await post(`/admin/conversations/${(await conversation())!.id}/delete`)
    for (const table of ['conversations', 'messages', 'calls', 'alerts']) expect(await count(table)).toBe(0)
    expect(await count('opt_outs')).toBe(1)
  })

  it('escapes what customers write', async () => {
    const { get } = await signIn()
    await text('<b>No heat</b>')
    const url = `/admin/conversations/${(await conversation())!.id}`
    expect(await get(url)).toContain('&lt;b&gt;No heat&lt;/b&gt;')
    expect(await get(`/admin/clients/${client.id}/conversations`)).toContain('(512) 867-5309')
  })
})

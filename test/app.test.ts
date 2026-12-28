import { applyD1Migrations, type D1Migration } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { NEW_CLIENT, parseClient, toE164 } from '../src/clients'

const ORIGIN = 'https://app.test'
const request = (path: string, init: RequestInit = {}) =>
  exports.default.fetch(new Request(ORIGIN + path, { redirect: 'manual', ...init }))
const post = (path: string, body: Record<string, string>, headers: Record<string, string> = {}) =>
  request(path, { method: 'POST', body: new URLSearchParams(body), headers: { Origin: ORIGIN, ...headers } })

const valid = {
  ...NEW_CLIENT,
  business_name: 'Cool <Air>',
  owner_name: 'Sam',
  owner_mobile: '(512) 555-0101',
  owner_email: 'sam@example.com',
  business_phone: '512-555-0102',
  twilio_number: '+1 512 555 0103',
  ignore_numbers: '512 555 0104\n5125550104',
}

beforeAll(() => applyD1Migrations(env.DB, (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS))
beforeEach(async () => {
  await env.DB.batch(['messages', 'opt_outs', 'conversations', 'calls', 'clients', 'login_attempts'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)))
})

const signIn = async () => {
  const res = await post('/admin/login', { password: 'test-password' })
  expect(res.status).toBe(302)
  return { Cookie: res.headers.get('Set-Cookie')!.split(';')[0] }
}

describe('client form', () => {
  it('normalises phone numbers', () => {
    expect(toE164('(512) 555-0101')).toBe('+15125550101')
    expect(toE164('+1 512.555.0101')).toBe('+15125550101')
    for (const bad of ['', '555-0101', '+44 20 7946 0958', '112 555 0101', '512555010x']) expect(toE164(bad)).toBeNull()
  })

  it('accepts a valid client and stores hours and ignored numbers as JSON', () => {
    const { client, errors } = parseClient(valid)
    expect(errors).toEqual({})
    expect(JSON.parse(client.hours)).toMatchObject({ mon: ['08:00', '17:00'], sun: null })
    expect(JSON.parse(client.ignore_numbers)).toEqual(['+15125550104'])
  })

  it('reports each bad field', () => {
    const { errors } = parseClient({
      ...valid,
      business_name: ' ',
      owner_email: 'nope',
      timezone: 'Mars/Base',
      mon_open: '18:00',
      avg_job_value: '-1',
      job_length_minutes: '',
      ignore_numbers: '123',
    })
    expect(Object.keys(errors).sort()).toEqual(
      ['avg_job_value', 'business_name', 'hours', 'ignore_numbers', 'job_length_minutes', 'owner_email', 'timezone'],
    )
  })
})

describe('admin login', () => {
  it('sends anonymous visitors to the login page', async () => {
    for (const path of ['/admin', '/admin/clients/new', '/admin/clients/1']) {
      expect((await request(path)).headers.get('Location')).toBe('/admin/login')
    }
    await post('/admin/clients/new', valid)
    expect(await env.DB.prepare('SELECT count(*) AS n FROM clients').first('n')).toBe(0)
  })

  it('sets a locked-down cookie that opens the admin', async () => {
    const res = await post('/admin/login', { password: 'test-password' })
    const cookie = res.headers.get('Set-Cookie')!
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) expect(cookie).toContain(flag)
    expect((await request('/admin', { headers: { Cookie: cookie.split(';')[0] } })).status).toBe(200)
  })

  it('drops the Secure flag on localhost only, so Safari can log in', async () => {
    const local = 'http://localhost:8787/admin'
    const res = await exports.default.fetch(
      new Request(`${local}/login`, {
        method: 'POST',
        redirect: 'manual',
        body: new URLSearchParams({ password: 'test-password' }),
        headers: { Origin: 'http://localhost:8787' },
      }),
    )
    const cookie = res.headers.get('Set-Cookie')!
    expect(cookie).toMatch(/^session=/)
    expect(cookie).not.toContain('Secure')
    const admin = await exports.default.fetch(new Request(local, { headers: { Cookie: cookie.split(';')[0] } }))
    expect(await admin.text()).toContain('Log out')
  })

  it('rejects a tampered session', async () => {
    const { Cookie } = await signIn()
    const forged = Cookie.replace(/=\d/, (m) => (m === '=9' ? '=8' : '=9'))
    expect((await request('/admin', { headers: { Cookie: forged } })).status).toBe(302)
  })

  it('blocks an IP after 5 wrong passwords, even with the right one', async () => {
    const from = (ip: string, password: string) => post('/admin/login', { password }, { 'CF-Connecting-IP': ip })
    for (let i = 0; i < 5; i++) expect((await from('1.1.1.1', 'wrong')).status).toBe(401)
    expect((await from('1.1.1.1', 'test-password')).status).toBe(429)
    expect((await from('2.2.2.2', 'test-password')).status).toBe(302)
  })

  it('rejects posts from another site', async () => {
    const res = await post('/admin/login', { password: 'test-password' }, { Origin: 'https://evil.test' })
    expect(res.status).toBe(403)
  })
})

describe('clients', () => {
  it('creates, edits, pauses, ticks off setup and deletes', async () => {
    const auth = await signIn()
    const url = (await post('/admin/clients/new', valid, auth)).headers.get('Location')!
    expect(url).toMatch(/^\/admin\/clients\/\d+$/)
    const row = () => env.DB.prepare('SELECT * FROM clients').first()

    const page = await (await request(url, { headers: auth })).text()
    expect(page).toContain('Cool &lt;Air&gt;')
    expect(page).not.toContain('<Air>')

    await post(url, { ...valid, business_name: 'New name' }, auth)
    await post(`${url}/pause`, {}, auth)
    await post(`${url}/checklist`, { done: 'forwarding' }, auth)
    expect(await row()).toMatchObject({ business_name: 'New name', active: 0, checklist: '["forwarding"]' })
    await post(`${url}/resume`, {}, auth)
    expect(await row()).toMatchObject({ active: 1 })

    await post(`${url}/delete`, {}, auth)
    expect(await row()).toBeNull()
  })

  it('refuses a Twilio number another client uses', async () => {
    const auth = await signIn()
    await post('/admin/clients/new', valid, auth)
    const res = await post('/admin/clients/new', valid, auth)
    expect(res.status).toBe(409)
    expect(await res.text()).toContain('Another client already uses this number.')
  })

  it('will not delete a client that has calls', async () => {
    const auth = await signIn()
    const url = (await post('/admin/clients/new', valid, auth)).headers.get('Location')!
    await env.DB.prepare("INSERT INTO calls (client_id, from_number, twilio_call_sid) VALUES (?, '+15125550199', 'CA1')")
      .bind(url.split('/').pop())
      .run()
    expect((await post(`${url}/delete`, {}, auth)).status).toBe(409)
    expect((await request(url, { headers: auth })).status).toBe(200)
  })
})

it('serves the public pages with the wording carriers look for', async () => {
  expect(await (await request('/privacy')).text()).toContain('We do not sell your information.')
  const terms = await (await request('/sms-terms')).text()
  expect(terms).toContain('Msg &amp; data rates may apply')
  expect(terms).toContain('Reply STOP to opt out, HELP for help')
})

import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { soundsLikeEmergency, validateReply } from '../src/ai'
import { type Client, type Hours, getClient } from '../src/clients'
import { runCron, weeklyReport } from '../src/cron'
import { openSlots } from '../src/google'
import { respond } from '../src/reply'
import { formatWhen, nextTextingTime, toUnix } from '../src/time'
import { encrypt, makeToken, readToken } from '../src/tokens'
import { ORIGIN, aiSays, call, conversation, count, fetchWorker, makeClient, mockServices, resetDb, signIn, text } from './helpers'

const TZ = 'America/Chicago'
let services: ReturnType<typeof mockServices>
let client: Client
beforeEach(async () => {
  await resetDb()
  client = await makeClient()
  services = mockServices()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})
/** Moves the app's clock. The database keeps real time, so tests that depend on both set columns directly. */
const setTime = (date: string, time: string) => vi.useFakeTimers({ now: toUnix(date, time, TZ) * 1000, toFake: ['Date'] })

describe('time', () => {
  it('converts local times, including across clock changes', () => {
    expect(toUnix('2026-12-29', '08:00', TZ)).toBe(Date.parse('2026-12-29T14:00:00Z') / 1000)
    expect(toUnix('2026-07-01', '08:00', TZ)).toBe(Date.parse('2026-07-01T13:00:00Z') / 1000)
    expect(toUnix('2027-03-14', '08:00', TZ)).toBe(Date.parse('2027-03-14T13:00:00Z') / 1000)
    expect(formatWhen(toUnix('2026-12-29', '08:00', TZ), TZ)).toBe('Tue, Dec 29 at 8:00 AM')
  })

  it('keeps reminders between 8am and 9pm', () => {
    const at = (date: string, time: string) => toUnix(date, time, TZ)
    expect(nextTextingTime(at('2026-12-29', '07:59'), TZ)).toBe(at('2026-12-29', '08:00'))
    expect(nextTextingTime(at('2026-12-29', '20:59'), TZ)).toBe(at('2026-12-29', '20:59'))
    expect(nextTextingTime(at('2026-12-31', '21:00'), TZ)).toBe(at('2027-01-01', '08:00'))
  })
})

describe('AI output checks', () => {
  const check = (reply: string, intent = 'continue') => validateReply(JSON.stringify(aiSays(reply, {}, intent)))

  it('accepts a normal reply and cleans the fields', () => {
    const result = validateReply(JSON.stringify(aiSays('What is your address?', { issue: ' no heat ', zip: 'n/a', name: '' })))
    expect(result!.fields).toMatchObject({ issue: 'no heat', zip: null, name: null })
  })

  it('rejects bad JSON, long replies, links, prices and invented confirmations', () => {
    expect(validateReply('Sure! Here you go')).toBeNull()
    expect(validateReply('null')).toBeNull()
    expect(check('', 'continue')).toBeNull()
    expect(check('Hi', 'made_up')).toBeNull()
    expect(check('x'.repeat(301))).toBeNull()
    for (const bad of ['See www.cool.com', 'Pay at cool.com today', 'It costs $89', 'About 150 dollars', "You're booked for 9am", 'Your visit is confirmed', 'We guarantee it']) {
      expect(check(bad), bad).toBeNull()
    }
    for (const fine of ['The team will confirm the time.', 'Would you like to get booked in?', 'Is 2 pm ok?']) {
      expect(check(fine), fine).not.toBeNull()
    }
  })

  it('spots emergencies without the AI', () => {
    for (const yes of ['I smell gas', 'there is a gas leak', 'smells like gas in here', 'rotten egg smell', 'my CO alarm is going off', 'carbon monoxide detector beeping', 'sparks from the furnace', 'burning smell from the vent', 'the unit is smoking']) {
      expect(soundsLikeEmergency(yes), yes).toBe(true)
    }
    for (const no of ['My gas furnace has no heat', 'the igniter is not sparking', 'AC is leaking water', 'I live in Colorado, CO 80014', 'replace the smoke detector']) {
      expect(soundsLikeEmergency(no), no).toBe(false)
    }
  })
})

describe('conversation', () => {
  it('collects details, alerts the owner early, then passes on the request', async () => {
    await call()
    services.ai = [
      aiSays("Sorry to hear that. What's the address?", { issue: 'no heat' }),
      aiSays('Thanks. What is your name, and when suits you?', { address: '12 Oak St', zip: '78701' }),
      aiSays('Thanks Maria. The team will confirm the time.', { name: 'Maria', preferred_window: 'tomorrow morning' }, 'booked_request'),
    ]
    await text('no heat')
    expect(services.ownerTexts()).toHaveLength(0)
    await text('12 Oak St 78701')
    expect(services.ownerTexts()).toHaveLength(1)
    expect(services.ownerTexts()[0]).toMatch(/^New lead: \(512\) 867-5309\. no heat\. 12 Oak St 78701\. Details/)
    await text('Maria, tomorrow morning')

    expect(await conversation()).toMatchObject({ status: 'booked_request', issue: 'no heat', name: 'Maria', ai_turns: 3, next_followup_at: null })
    expect(services.customerTexts().at(-1)).toBe('Thanks Maria. The team will confirm the time.')
    expect(services.ownerTexts()).toHaveLength(2)
    expect(services.emails[1]).toMatchObject({ to: 'sam@example.com', subject: 'Visit requested: Maria, (512) 867-5309' })
    expect(services.emails[1].text).toContain('): Maria, tomorrow morning')
    // The next prompt carries what is already known.
    expect(services.prompts[2].messages[0].content).toContain('issue: no heat; address: 12 Oak St')
  })

  it('tries the second model, then finishes with the script when the AI is down', async () => {
    await call()
    services.ai = ['not json', aiSays('What is the address?', { issue: 'no cool' })]
    await text('ac is dead')
    expect(services.prompts.map((p) => p.model)).toEqual(['openai/gpt-oss-120b', 'openai/gpt-oss-20b'])
    expect(services.customerTexts().at(-1)).toBe('What is the address?')

    await text('5 Elm Rd Austin 78702')
    await text('Friday after 3')
    expect(await conversation()).toMatchObject({ status: 'booked_request', address: '5 Elm Rd Austin 78702', zip: '78702', preferred_window: 'Friday after 3' })
    expect(services.customerTexts().slice(-2)).toEqual([
      'Got it. What day and time works best for a visit?',
      "Thanks. I've passed your request to Cool Air. The team will confirm the time with you here.",
    ])
  })

  it('answers an emergency with fixed safety advice and an urgent alert, without asking the AI', async () => {
    await call()
    await text('I smell gas near the furnace')
    expect(services.prompts).toHaveLength(0)
    expect(services.customerTexts().at(-1)).toContain('leave the house now, then call 911')
    expect(services.ownerTexts()[0]).toMatch(/^URGENT/)
    expect((await conversation())!.status).toBe('handed_off')
  })

  it('hands off when asked, then forwards later texts once each and ignores small talk', async () => {
    await call()
    services.ai = [aiSays("I'll ask the team to call you.", {}, 'human')]
    await text('can a person call me')
    expect(services.ownerTexts()[0]).toMatch(/^Please call back/)
    await text('thanks!')
    expect(services.ownerTexts()).toHaveLength(1)
    await text('after 5 is best')
    await text('gate code is 1234')
    expect(services.ownerTexts()).toHaveLength(3)
    expect(services.customerTexts().filter((t) => t.startsWith('Got it.'))).toHaveLength(1)
    await text('actually now I smell gas')
    expect(services.customerTexts().at(-1)).toContain('911')
  })

  it('treats "leave me alone" as an opt-out and sends nothing more', async () => {
    await call()
    services.ai = [aiSays('', {}, 'stop')]
    await text('leave me alone')
    expect((await conversation())!.status).toBe('opted_out')
    expect(services.customerTexts()).toHaveLength(1)
  })

  it('hands off after 10 assistant replies', async () => {
    await call()
    await env.DB.prepare('UPDATE conversations SET ai_turns = 10').run()
    await text('hmm')
    expect(services.prompts).toHaveLength(0)
    expect((await conversation())!.status).toBe('handed_off')
  })

  it('does not reply for a paused client', async () => {
    await env.DB.prepare('UPDATE clients SET active = 0').run()
    await text('no heat')
    expect(services.texts).toHaveLength(0)
    expect(await count('messages')).toBe(1)
  })

  it('answers several quick texts together', async () => {
    await call()
    const conv = (await conversation())!
    const add = (body: string) =>
      env.DB.prepare("INSERT INTO messages (conversation_id, direction, body) VALUES (?, 'in', ?) RETURNING id").bind(conv.id, body).first<number>('id')
    const first = await add('my ac')
    const second = await add('is broken')
    services.ai = [aiSays('What is the address?', { issue: 'no cool' })]
    await respond(env, client, conv.id as number, first!)
    expect(services.prompts).toHaveLength(0)
    await Promise.all([respond(env, client, conv.id as number, second!), respond(env, client, conv.id as number, second!)])
    expect(services.customerTexts()).toHaveLength(2)
  })
})

describe('owner alerts', () => {
  it('retries only the part that failed', async () => {
    setTime('2026-12-29', '12:00') // not a Monday, so no weekly report
    await call()
    services.resendStatus = 500
    await text('I smell gas')
    expect(services.ownerTexts()).toHaveLength(1)
    const { get } = await signIn()
    expect(await get('/admin')).toContain('fully go out. Resend refused the email')
    services.resendStatus = 200
    await env.DB.prepare('UPDATE alerts SET created_at = created_at - 120').run()
    await runCron(env)
    expect(services.emails).toHaveLength(1)
    expect(services.ownerTexts()).toHaveLength(1)
    await runCron(env)
    expect(services.emails).toHaveLength(1)
  })
})

describe('confirm link', () => {
  const open = async () => {
    await call()
    await text('I need a person: no heat')
    await text('9 Pine Ave 78703')
    const link = services.ownerTexts()[0].match(/https:\S+/)![0]
    return link.replace(ORIGIN, '')
  }
  const confirm = (path: string, when: string) =>
    fetchWorker(path, { method: 'POST', body: new URLSearchParams({ when }), headers: { Origin: ORIGIN } })

  it('books in the client timezone, texts the customer once, and allows a move', async () => {
    const path = await open()
    expect(await (await fetchWorker(path)).text()).toContain('9 Pine Ave 78703')
    expect(await (await confirm(path, '2099-06-02T10:30')).text()).toContain('texted the customer')
    expect(await env.DB.prepare('SELECT start_at FROM bookings').first('start_at')).toBe(toUnix('2099-06-02', '10:30', TZ))
    expect(services.customerTexts().at(-1)).toContain('your visit is confirmed for Tue, Jun 2 at 10:30 AM')
    const sent = services.customerTexts().length
    await confirm(path, '2099-06-02T10:30')
    expect(services.customerTexts()).toHaveLength(sent)
    await confirm(path, '2099-06-03T09:00')
    expect(services.customerTexts().at(-1)).toContain('now set for Wed, Jun 3 at 9:00 AM')
    expect(await count('bookings')).toBe(1)
    expect((await conversation())!.status).toBe('booked')
  })

  it('refuses past times and says when the customer could not be texted', async () => {
    const path = await open()
    expect((await confirm(path, '2020-01-01T10:00')).status).toBe(400)
    expect((await confirm(path, 'garbage')).status).toBe(400)
    expect(await count('bookings')).toBe(0)
    await text('STOP')
    expect(await (await confirm(path, '2099-06-02T10:30')).text()).toContain('Please call them')
  })

  it('refuses forged, expired and wrong-purpose links', async () => {
    const path = await open()
    const token = path.split('/').pop()!
    expect((await fetchWorker(path.replace(/\/confirm\/\d+/, '/confirm/999'))).status).toBe(410)
    expect(await readToken(env, 'google', token)).toBeNull()
    expect((await fetchWorker('/confirm/junk')).status).toBe(410)
    vi.useFakeTimers({ now: Date.now() + 73 * 3600_000, toFake: ['Date'] })
    expect((await fetchWorker(path)).status).toBe(410)
  })
})

describe('cron', () => {
  const makeDue = () => env.DB.prepare('UPDATE conversations SET next_followup_at = unixepoch() - 1').run()

  it('sends two reminders, then stops', async () => {
    setTime('2026-12-29', '12:00')
    await call()
    expect((await conversation())!.next_followup_at).toBe(toUnix('2026-12-29', '12:15', TZ))
    await makeDue()
    await runCron(env)
    expect(services.customerTexts()[1]).toContain('Still need help')
    expect((await conversation())!.next_followup_at).toBe(toUnix('2026-12-30', '10:00', TZ))
    await makeDue()
    await runCron(env)
    expect(services.customerTexts()[2]).toContain('last reminder')
    expect((await conversation())!.next_followup_at).toBeNull()
    await runCron(env)
    expect(services.customerTexts()).toHaveLength(3)
  })

  it('waits for morning instead of texting at night', async () => {
    setTime('2026-12-29', '22:00')
    await call()
    await makeDue()
    await runCron(env)
    expect(services.customerTexts()).toHaveLength(1)
    expect((await conversation())!.next_followup_at).toBe(toUnix('2026-12-30', '08:00', TZ))
  })

  it('cancels the reminder when the customer replies', async () => {
    await call()
    services.ai = [aiSays('ok', {}, 'human')]
    await text('call me')
    expect((await conversation())!.next_followup_at).toBeNull()
  })

  it('answers a text that was missed', async () => {
    await call()
    await text('no heat')
    await env.DB.prepare('UPDATE conversations SET handled_message_id = 0, last_inbound_at = unixepoch() - 120').run()
    const before = services.customerTexts().length
    await runCron(env)
    await runCron(env)
    expect(services.customerTexts()).toHaveLength(before + 1)
  })

  it('emails the weekly report once, on Monday from 8am local', async () => {
    await call()
    await env.DB.prepare("INSERT INTO calls (client_id, from_number, twilio_call_sid) VALUES (?, '+12125550100', 'SIM1')").bind(client.id).run()
    const reports = () => services.emails.filter((e) => e.cc)
    // 2027-01-04 is a Monday.
    setTime('2027-01-04', '07:59')
    await runCron(env)
    setTime('2027-01-05', '09:00')
    await runCron(env)
    expect(reports()).toHaveLength(0)
    setTime('2027-01-04', '08:01')
    await runCron(env)
    await env.DB.prepare("UPDATE clients SET last_report_on = '2027-01-04'").run()
    await runCron(env)
    expect(reports()).toHaveLength(1)
    expect(reports()[0]).toMatchObject({ to: 'sam@example.com', cc: 'admin@example.com' })
  })

  it('counts real customers only, and labels revenue as an estimate', async () => {
    await call()
    await text('no heat')
    await env.DB.prepare('INSERT INTO bookings (client_id, conversation_id, start_at, end_at) VALUES (?, ?, 1, 2)')
      .bind(client.id, (await conversation())!.id)
      .run()
    await env.DB.prepare("INSERT INTO calls (client_id, from_number, twilio_call_sid) VALUES (?, '+12125550100', 'SIM1')").bind(client.id).run()
    expect(await weeklyReport(env, client, false)).toMatchObject({ calls: 1, texts: 2, replied: 1, booked: 1, revenue: 400, leads: [{ issue: 'no heat' }] })
    expect((await weeklyReport(env, client, true)).calls).toBe(2)

    const { post } = await signIn()
    expect(await (await post(`/admin/clients/${client.id}/report`)).text()).toContain('Test report sent')
    const email = services.emails.at(-1)!
    expect(email).toMatchObject({ to: 'admin@example.com' })
    expect(email.html).toContain('Revenue recovered (estimate)')
    expect(email.text).toContain('Revenue recovered (estimate): $400')
  })
})

describe('Google Calendar', () => {
  const hours = JSON.parse('{"mon":["08:00","12:00"],"tue":["08:00","12:00"],"wed":null,"thu":["08:00","12:00"],"fri":null,"sat":null,"sun":null}') as Hours
  const at = (date: string, time: string) => toUnix(date, time, TZ)

  it('offers open times inside business hours only', () => {
    // Monday 7am: 8am is too soon, 10am is free. Tuesday 8am is busy.
    const busy = [{ start: at('2027-01-05', '09:00'), end: at('2027-01-05', '09:30') }]
    expect(openSlots(hours, busy, at('2027-01-04', '07:00'), TZ, 120)).toEqual([
      at('2027-01-04', '10:00'),
      at('2027-01-05', '10:00'),
      at('2027-01-07', '08:00'),
    ])
  })

  const useCalendar = async () => {
    await env.DB.prepare("UPDATE clients SET booking_mode = 'calendar', google_tokens = ?").bind(await encrypt(env, 'secret-refresh')).run()
    client = (await getClient(env.DB, String(client.id)))!
    await call()
    services.ai = [aiSays('When?', { issue: 'no heat', address: '12 Oak St', name: 'Maria', preferred_window: 'soon' })]
    await text('no heat, 12 Oak St, Maria, soon')
    return JSON.parse((await conversation())!.offered_slots as string) as number[]
  }

  it('offers times and books the one the customer picks', async () => {
    const slots = await useCalendar()
    expect(slots.length).toBeGreaterThan(1)
    expect(services.customerTexts().at(-1)).toContain(`2) ${formatWhen(slots[1], TZ)}`)
    await text('2')
    expect(services.events).toHaveLength(1)
    expect(services.events[0].body).toMatchObject({ summary: 'no heat (Maria)', start: { dateTime: new Date(slots[1] * 1000).toISOString() } })
    expect(services.customerTexts().at(-1)).toContain(`You're booked with Cool Air for ${formatWhen(slots[1], TZ)}`)
    expect((await conversation())!.status).toBe('booked')
    expect(services.ownerTexts().at(-1)).toMatch(/^Visit booked/)
  })

  it('offers new times when the slot was just taken', async () => {
    const slots = await useCalendar()
    services.busy = [{ start: new Date(slots[0] * 1000).toISOString(), end: new Date((slots[0] + 7200) * 1000).toISOString() }]
    await text('1')
    expect(services.events).toHaveLength(0)
    expect(services.customerTexts().at(-1)).toContain('that time was just taken')
    expect(JSON.parse((await conversation())!.offered_slots as string)).not.toContain(slots[0])
  })

  it('falls back to the owner when none of the times suit, or access was removed', async () => {
    await useCalendar()
    services.ai = [aiSays('I will ask. The team will confirm.', { preferred_window: 'Saturday' }, 'booked_request')]
    await text('only Saturday works')
    expect((await conversation())!).toMatchObject({ status: 'booked_request', preferred_window: 'Saturday' })

    await env.DB.prepare("UPDATE conversations SET status = 'open'").run()
    services.googleFails = true
    await text('1')
    expect((await conversation())!.status).toBe('booked_request')
    expect(await env.DB.prepare('SELECT google_tokens FROM clients').first('google_tokens')).toBeNull()
    expect(await count('bookings')).toBe(0)
  })

  it('connects through a signed link and stores the token encrypted', async () => {
    const start = await fetchWorker(`/google/connect/${await makeToken(env, 'google', client.id)}`)
    const url = new URL(start.headers.get('Location')!)
    expect(url.origin).toBe('https://accounts.google.com')
    expect((await fetchWorker('/google/callback?code=x&state=forged.1.2')).status).toBe(410)
    const done = await fetchWorker(`/google/callback?code=x&state=${url.searchParams.get('state')}`)
    expect(await done.text()).toContain('Calendar connected')
    const stored = await env.DB.prepare('SELECT google_tokens FROM clients').first<string>('google_tokens')
    expect(stored).toBeTruthy()
    expect(stored).not.toContain('secret-refresh')
  })
})

it('runs the whole flow in the simulator without sending anything', async () => {
  const { post, get } = await signIn()
  const who = { client: String(client.id), line: '123' }
  const view = `/admin/simulate?client=${client.id}&line=123`
  expect(await get((await post('/admin/simulate/call', who)).headers.get('Location')!)).toContain('texting you right now')
  await post('/admin/simulate/followup', who)
  for (const body of ['No heat', '1 Main St 78701', 'Tuesday 9am']) await post('/admin/simulate/text', { ...who, body })
  const page = await get(view)
  for (const part of ['Missed call', 'Still need help', 'Owner alerted: Visit requested', 'Tuesday 9am']) expect(page).toContain(part)

  const path = page.match(/href="https:\/\/app\.test(\/confirm\/[^"]+)"/)![1]
  await fetchWorker(path, { method: 'POST', body: new URLSearchParams({ when: '2099-06-02T10:30' }), headers: { Origin: ORIGIN } })
  expect(await get(view)).toContain('your visit is confirmed')
  expect(services.texts).toHaveLength(0)
  expect(services.emails).toHaveLength(0)
})

import { type Client, type Hours } from './clients'
import { type Conversation, fullAddress } from './conversations'
import { addDays, local, now, toUnix } from './time'
import { decrypt, encrypt } from './tokens'
import { isTestNumber } from './twilio'

const SCOPES = 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy'
const API = 'https://www.googleapis.com/calendar/v3'

export const googleReady = (env: Env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.TOKEN_ENC_KEY)
export const usesCalendar = (env: Env, client: Client) =>
  client.booking_mode === 'calendar' && !!client.google_tokens && googleReady(env)

const redirectUri = (env: Env) => `${env.APP_URL}/google/callback`

export const consentUrl = (env: Env, state: string) =>
  `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(env),
    response_type: 'code',
    scope: SCOPES,
    access_type: 'offline',
    prompt: 'consent',
    state,
  })}`

async function tokenRequest(env: Env, params: Record<string, string>) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, ...params }),
    signal: AbortSignal.timeout(8000),
  })
  return res.json<{ access_token?: string; refresh_token?: string; scope?: string; error?: string }>()
}

/** Finishes the consent flow. Returns an error message, or null when connected. */
export async function connect(env: Env, clientId: string, code: string): Promise<string | null> {
  const token = await tokenRequest(env, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(env) })
  if (!token.refresh_token) return 'Google did not return access. Open the link and try again.'
  if (!SCOPES.split(' ').every((scope) => token.scope?.split(' ').includes(scope))) {
    return 'Both calendar permissions are needed. Open the link again and tick every box.'
  }
  await env.DB.prepare('UPDATE clients SET google_tokens = ? WHERE id = ?')
    .bind(await encrypt(env, token.refresh_token), clientId)
    .run()
  return null
}

export async function disconnect(env: Env, client: Client) {
  await env.DB.prepare('UPDATE clients SET google_tokens = NULL WHERE id = ?').bind(client.id).run()
  if (!client.google_tokens) return
  try {
    const token = await decrypt(env, client.google_tokens)
    await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token }) })
  } catch (e) {
    console.warn({ message: 'Google revoke failed', client: client.id, error: String(e) })
  }
}

async function accessToken(env: Env, client: Client) {
  const token = await tokenRequest(env, {
    grant_type: 'refresh_token',
    refresh_token: await decrypt(env, client.google_tokens!),
  })
  if (token.error === 'invalid_grant') {
    // The owner removed access. Forget it, so the admin shows the calendar as disconnected.
    await env.DB.prepare('UPDATE clients SET google_tokens = NULL WHERE id = ?').bind(client.id).run()
  }
  if (!token.access_token) throw new Error(`Google refused the calendar connection (${token.error})`)
  return token.access_token
}

type Busy = { start: number; end: number }

/** Up to three open starts within business hours, at least two hours away and at most two a day. */
export function openSlots(hours: Hours, busy: Busy[], from: number, tz: string, minutes: number): number[] {
  const slots: number[] = []
  const length = minutes * 60
  let date = local(from, tz).date
  for (let i = 0; i < 7 && slots.length < 3; i++, date = addDays(date, 1)) {
    const open = hours[local(toUnix(date, '12:00', tz), tz).day]
    if (!open) continue
    const close = toUnix(date, open[1], tz)
    let today = 0
    for (let start = toUnix(date, open[0], tz); start + length <= close && today < 2 && slots.length < 3; start += length) {
      if (start < from + 2 * 3600 || busy.some((b) => start < b.end && start + length > b.start)) continue
      slots.push(start)
      today++
    }
  }
  return slots
}

async function busyTimes(env: Env, client: Client, token: string, timeMin: number, timeMax: number): Promise<Busy[]> {
  const res = await fetch(`${API}/freeBusy`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      timeMin: new Date(timeMin * 1000).toISOString(),
      timeMax: new Date(timeMax * 1000).toISOString(),
      items: [{ id: 'primary' }],
    }),
    signal: AbortSignal.timeout(8000),
  })
  const data = await res.json<{ calendars?: { primary?: { busy?: { start: string; end: string }[]; errors?: unknown } } }>()
  const primary = data.calendars?.primary
  // Treating an error as "nothing is busy" would double-book the owner.
  if (!res.ok || !primary?.busy || primary.errors) throw new Error(`Google free/busy failed (HTTP ${res.status})`)
  const calendar = primary.busy.map((b) => ({ start: Date.parse(b.start) / 1000, end: Date.parse(b.end) / 1000 }))
  const { results } = await env.DB.prepare('SELECT start_at AS start, end_at AS end FROM bookings WHERE client_id = ? AND end_at > ? AND google_event_id IS NOT NULL')
    .bind(client.id, timeMin)
    .all<Busy>()
  return [...calendar, ...results]
}

export async function findSlots(env: Env, client: Client): Promise<number[]> {
  const from = now()
  const busy = await busyTimes(env, client, await accessToken(env, client), from, from + 8 * 86400)
  return openSlots(JSON.parse(client.hours), busy, from, client.timezone, client.job_length_minutes)
}

// Google wants 5 or more characters from 0-9 and a-v. A fixed id makes a retry update the event, not add another.
const eventId = (conversation: Conversation) => `conv${conversation.id}`.padEnd(8, 'v')

/** Creates the visit in the calendar, or moves it if this conversation already has one. */
export async function saveEvent(env: Env, client: Client, conversation: Conversation, start: number, end: number, token?: string) {
  token ??= await accessToken(env, client)
  const id = eventId(conversation)
  const event = {
    id,
    status: 'confirmed',
    summary: `${conversation.issue ?? 'HVAC visit'} (${conversation.name ?? conversation.customer_number})`,
    location: fullAddress(conversation),
    description: `Phone: ${conversation.customer_number}\nBooked by text through Jenisys.`,
    start: { dateTime: new Date(start * 1000).toISOString() },
    end: { dateTime: new Date(end * 1000).toISOString() },
  }
  const send = (method: string, path: string) =>
    fetch(`${API}/calendars/primary/events${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(8000),
    })
  let res = await send('POST', '')
  if (res.status === 409) res = await send('PATCH', `/${id}`)
  if (!res.ok) throw new Error(`Google could not save the event (HTTP ${res.status})`)
  return id
}

/** Books an offered slot. Simulator bookings never reach the calendar. Returns false if it was taken in the meantime. Throws if Google fails. */
export async function bookSlot(env: Env, client: Client, conversation: Conversation, start: number): Promise<boolean> {
  const end = start + client.job_length_minutes * 60
  const token = await accessToken(env, client)
  const busy = await busyTimes(env, client, token, start, end)
  if (start < now() || busy.some((b) => start < b.end && end > b.start)) return false
  const test = isTestNumber(conversation.customer_number)
  // Claim the slot in our database first, so two customers replying at once can't both get it.
  const claim = await env.DB.prepare(
    'INSERT INTO bookings (client_id, conversation_id, start_at, end_at, google_event_id) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING',
  )
    .bind(client.id, conversation.id, start, end, test ? null : eventId(conversation))
    .run()
  if (!claim.meta.changes) return false
  try {
    if (!test) await saveEvent(env, client, conversation, start, end, token)
    return true
  } catch (e) {
    await env.DB.prepare('DELETE FROM bookings WHERE conversation_id = ?').bind(conversation.id).run()
    throw e
  }
}

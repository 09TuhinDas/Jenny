export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
export type Hours = Record<(typeof DAYS)[number], [open: string, close: string] | null>

export const TIMEZONES: Record<string, string> = {
  'America/New_York': 'Eastern',
  'America/Chicago': 'Central',
  'America/Denver': 'Mountain',
  'America/Phoenix': 'Arizona',
  'America/Los_Angeles': 'Pacific',
  'America/Anchorage': 'Alaska',
  'Pacific/Honolulu': 'Hawaii',
}

/** Setup steps ticked by hand. "Twilio number set" is read from the client itself. */
export const CHECKLIST = {
  webhooks: 'Twilio webhooks set',
  forwarding: 'Call forwarding tested',
  '10dlc': 'A2P 10DLC approved',
}

/** What the form edits. Column names match the clients table. */
export type ClientInput = {
  business_name: string
  owner_name: string
  owner_mobile: string
  owner_email: string
  business_phone: string
  twilio_number: string | null
  timezone: string
  service_area: string
  hours: string
  services: string
  emergency_policy: string
  ai_notes: string
  avg_job_value: number
  job_length_minutes: number
  booking_mode: 'request' | 'calendar'
  ignore_numbers: string
}

export type Client = ClientInput & {
  id: number
  google_tokens: string | null
  checklist: string
  active: number
  created_at: number
}

/** Raw text values, keyed by form field name. */
export type Form = Record<string, string>

/** Normalises a +1 number to E.164, or returns null if it isn't one. */
export function toE164(input: string): string | null {
  const digits = input.replace(/[\s().+-]/g, '').replace(/^1(?=\d{10}$)/, '')
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? `+1${digits}` : null
}

export const formatPhone = (e164: string) => e164.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '($1) $2-$3')

export function parseClient(form: Form): { client: ClientInput; errors: Form } {
  const errors: Form = {}
  const text = (key: string) => (form[key] ?? '').trim()
  const required = (key: string) => {
    if (!text(key)) errors[key] = 'Required.'
    return text(key)
  }
  const phone = (key: string) => {
    const number = toE164(text(key))
    if (!number) errors[key] = 'Enter a 10-digit US or Canadian number.'
    return number ?? ''
  }
  const wholeNumber = (key: string, min: number, max: number) => {
    const n = Number(text(key))
    if (!text(key) || !Number.isInteger(n) || n < min || n > max) {
      errors[key] = `Enter a whole number from ${min} to ${max}.`
    }
    return n
  }

  const owner_email = required('owner_email')
  if (owner_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(owner_email)) errors.owner_email = 'Enter a valid email.'

  const timezone = text('timezone')
  if (!Object.hasOwn(TIMEZONES, timezone)) errors.timezone = 'Pick a timezone.'

  const hours = {} as Hours
  for (const day of DAYS) {
    const open = text(`${day}_open`)
    const close = text(`${day}_close`)
    hours[day] = open || close ? [open, close] : null
    const valid = [open, close].every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) && open < close
    if (hours[day] && !valid) errors.hours = 'Each open day needs an opening time before its closing time.'
  }

  const ignore = text('ignore_numbers').split(/[\n,]/).map((s) => s.trim()).filter(Boolean)
  const badIgnore = ignore.filter((s) => !toE164(s))
  if (badIgnore.length) errors.ignore_numbers = `Not a US or Canadian number: ${badIgnore.join(', ')}`

  const client: ClientInput = {
    business_name: required('business_name'),
    owner_name: required('owner_name'),
    owner_mobile: phone('owner_mobile'),
    owner_email,
    business_phone: phone('business_phone'),
    twilio_number: text('twilio_number') ? phone('twilio_number') : null,
    timezone,
    service_area: text('service_area'),
    hours: JSON.stringify(hours),
    services: text('services'),
    emergency_policy: text('emergency_policy'),
    ai_notes: text('ai_notes'),
    avg_job_value: wholeNumber('avg_job_value', 0, 100000),
    job_length_minutes: wholeNumber('job_length_minutes', 15, 1440),
    booking_mode: text('booking_mode') === 'calendar' ? 'calendar' : 'request',
    ignore_numbers: JSON.stringify([...new Set(ignore.map(toE164))]),
  }
  return { client, errors }
}

/** Turns a stored client back into form values. */
export function toForm(client: Client): Form {
  const form: Form = {}
  for (const [key, value] of Object.entries(client)) form[key] = String(value ?? '')
  const hours: Hours = JSON.parse(client.hours)
  for (const day of DAYS) {
    form[`${day}_open`] = hours[day]?.[0] ?? ''
    form[`${day}_close`] = hours[day]?.[1] ?? ''
  }
  form.ignore_numbers = JSON.parse(client.ignore_numbers).join('\n')
  return form
}

export const NEW_CLIENT: Form = {
  timezone: 'America/New_York',
  avg_job_value: '0',
  job_length_minutes: '120',
  ...Object.fromEntries(
    DAYS.slice(0, 5).flatMap((day) => [
      [`${day}_open`, '08:00'],
      [`${day}_close`, '17:00'],
    ]),
  ),
}

export const listClients = async (db: D1Database) =>
  (await db.prepare('SELECT * FROM clients ORDER BY business_name').all<Client>()).results

export const getClient = (db: D1Database, id: string) =>
  db.prepare('SELECT * FROM clients WHERE id = ?').bind(id).first<Client>()

export const getClientByTwilioNumber = (db: D1Database, number: string) =>
  db.prepare('SELECT * FROM clients WHERE twilio_number = ?').bind(number).first<Client>()

/** Inserts, or updates when an id is given. Returns the id, or null if the Twilio number is taken. */
export async function saveClient(db: D1Database, client: ClientInput, id?: string): Promise<number | null> {
  const columns = Object.keys(client)
  const sql = id
    ? `UPDATE clients SET ${columns.map((col) => `${col} = ?`).join(', ')} WHERE id = ? RETURNING id`
    : `INSERT INTO clients (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')}) RETURNING id`
  try {
    const values = Object.values(client)
    return await db.prepare(sql).bind(...(id ? [...values, id] : values)).first<number>('id')
  } catch (e) {
    if (String(e).includes('UNIQUE constraint failed: clients.twilio_number')) return null
    throw e
  }
}

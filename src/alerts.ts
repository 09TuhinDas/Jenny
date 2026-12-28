import { type Client, formatPhone } from './clients'
import { type Conversation, fullAddress, getMessages } from './conversations'
import { sendEmail } from './email'
import { formatWhen } from './time'
import { makeToken } from './tokens'
import { isSimulating, isTestNumber, sendSms } from './twilio'

export type AlertKind = 'lead' | 'booked_request' | 'booked' | 'human' | 'emergency' | 'message' | 'undeliverable'
export type Alert = {
  id: number
  conversation_id: number
  kind: AlertKind
  sms: string
  subject: string
  body: string
  sms_sid: string | null
  email_id: string | null
  attempts: number
  error: string | null
  created_at: number
}

const HEADLINES: Record<AlertKind, string> = {
  lead: 'New lead',
  booked_request: 'Visit requested',
  booked: 'Visit booked',
  human: 'Please call back',
  emergency: 'URGENT, possible emergency',
  message: 'New text from',
  undeliverable: "Missed call, and our text didn't go through. Please call",
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 3)}...` : s)

/** Saves an alert for the owner and tries to send it. The cron job retries whatever didn't go out. */
export async function alertOwner(env: Env, client: Client, conversation: Conversation, kind: AlertKind, detail = '') {
  const phone = formatPhone(conversation.customer_number)
  const headline = `${HEADLINES[kind]}: ${conversation.name ? `${cut(conversation.name, 40)}, ` : ''}${phone}`
  const facts = [conversation.issue, fullAddress(conversation), detail || conversation.preferred_window]
  const summary = facts.filter(Boolean).map((f) => cut(f!, 90)).join('. ')
  const link = `${env.APP_URL}/confirm/${await makeToken(env, 'confirm', conversation.id)}`
  const linkLabel = kind === 'booked' ? 'Details' : 'Details and booking'
  const transcript = (await getMessages(env.DB, conversation.id)).map(
    (m) => `${m.direction === 'in' ? 'Customer' : client.business_name} (${formatWhen(m.created_at, client.timezone)}): ${m.body}`,
  )
  const body = [
    headline,
    '',
    `Problem: ${conversation.issue ?? 'not given'}`,
    `Address: ${fullAddress(conversation) || 'not given'}`,
    `Urgency: ${conversation.urgency ?? 'not given'}`,
    `Preferred time: ${conversation.preferred_window ?? 'not given'}`,
    ...(detail ? ['', detail] : []),
    '',
    `${linkLabel} (link works for 72 hours): ${link}`,
    '',
    'Conversation',
    ...transcript,
  ].join('\n')

  const alert = (await env.DB.prepare(
    'INSERT INTO alerts (conversation_id, kind, sms, subject, body) VALUES (?, ?, ?, ?, ?) RETURNING *',
  )
    .bind(conversation.id, kind, `${headline}. ${summary ? `${summary}. ` : ''}${linkLabel}: ${link}`, headline, body)
    .first<Alert>())!
  await deliver(env, client, conversation.customer_number, alert)
}

/** Sends the parts of an alert that haven't gone out yet. */
export async function deliver(env: Env, client: Client, customer: string, alert: Alert) {
  const simulate = isSimulating(env) || isTestNumber(customer)
  const attempt = async (sent: string | null, send: () => Promise<string>) => {
    if (sent) return { id: sent, error: null }
    if (simulate) return { id: `SIM${crypto.randomUUID()}`, error: null }
    try {
      return { id: await send(), error: null }
    } catch (e) {
      return { id: null, error: e instanceof Error ? e.message : String(e) }
    }
  }
  const [sms, email] = await Promise.all([
    attempt(alert.sms_sid, () => sendSms(env, client.twilio_number, client.owner_mobile, alert.sms)),
    attempt(alert.email_id, () =>
      sendEmail(env, { to: client.owner_email, subject: alert.subject, text: alert.body, key: `alert-${alert.id}` }),
    ),
  ])
  const error = [sms.error, email.error].filter(Boolean).join(' ') || null
  if (error) console.error({ message: 'owner alert not fully sent', alert: alert.id, client: client.id, error })
  await env.DB.prepare('UPDATE alerts SET sms_sid = ?, email_id = ?, error = ?, attempts = attempts + 1 WHERE id = ?')
    .bind(sms.id, email.id, error, alert.id)
    .run()
}

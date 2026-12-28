import { type Fields } from './ai'
import { alertOwner } from './alerts'
import { type Client, formatPhone } from './clients'
import { addDays, local, nextTextingTime, now, toUnix } from './time'
import { sendSms } from './twilio'

export type Conversation = Fields & {
  id: number
  client_id: number
  customer_number: string
  status: string
  ai_turns: number
  followup_stage: number
  handled_message_id: number
  offered_slots: string | null
  created_at: number
}
export type Message = {
  id: number
  direction: 'in' | 'out'
  body: string
  provider: string | null
  error_code: number | null
  created_at: number
}

/** The address, with the ZIP added if the customer didn't write it as part of it. */
export const fullAddress = ({ address, zip }: Pick<Fields, 'address' | 'zip'>) =>
  [address, zip && !address?.includes(zip) && zip].filter(Boolean).join(' ')

const STOP_WORDS = ['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'QUIT', 'END', 'REVOKE', 'OPTOUT']
const START_WORDS = ['START', 'UNSTOP']

// +1 is shared with these Caribbean and Atlantic countries.
const OTHER_COUNTRIES =
  /^\+1(242|246|264|268|284|345|441|473|649|658|664|721|758|767|784|809|829|849|868|869|876)/

/** Blocked callers arrive as things like "anonymous" or +7378742833, which fail the first check. */
export const canText = (number: string) =>
  /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(number) && !OTHER_COUNTRIES.test(number)

const firstText = (client: Client) =>
  `Hi, this is ${client.business_name}. Sorry we missed your call! What's going on with your heating or AC? ` +
  `Reply here and we'll get you booked. Reply STOP to opt out.`

export const getConversation = (db: D1Database, id: number | string) =>
  db.prepare('SELECT * FROM conversations WHERE id = ?').bind(id).first<Conversation>()

export const latestConversation = (db: D1Database, clientId: number, number: string) =>
  db
    .prepare('SELECT * FROM conversations WHERE client_id = ? AND customer_number = ? ORDER BY id DESC LIMIT 1')
    .bind(clientId, number)
    .first<Conversation>()

const newConversation = async (db: D1Database, clientId: number, number: string) =>
  (await db
    .prepare('INSERT INTO conversations (client_id, customer_number) VALUES (?, ?) RETURNING *')
    .bind(clientId, number)
    .first<Conversation>())!

export const getMessages = async (db: D1Database, conversationId: number) =>
  (await db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id').bind(conversationId).all<Message>())
    .results

const isOptedOut = (db: D1Database, clientId: number, number: string) =>
  db.prepare('SELECT 1 FROM opt_outs WHERE client_id = ? AND number = ?').bind(clientId, number).first()

/** Texts the customer and records it. Returns false, sending nothing, if they opted out. Throws if Twilio fails. */
export async function textCustomer(env: Env, client: Client, conversation: Conversation, body: string, provider = 'system') {
  if (await isOptedOut(env.DB, client.id, conversation.customer_number)) return false
  const sid = await sendSms(env, client.twilio_number, conversation.customer_number, body)
  await env.DB.prepare(
    "INSERT INTO messages (conversation_id, direction, body, twilio_sid, provider) VALUES (?, 'out', ?, ?, ?)",
  )
    .bind(conversation.id, body, sid, provider)
    .run()
  return true
}

/** Plans the next reminder: 15 minutes after our text, then 10am the next day, then none. */
export async function scheduleFollowUp(env: Env, client: Client, conversation: Conversation) {
  const { timezone } = client
  const at = [now() + 15 * 60, toUnix(addDays(local(now(), timezone).date, 1), '10:00', timezone)][conversation.followup_stage]
  await env.DB.prepare("UPDATE conversations SET next_followup_at = ? WHERE id = ? AND status = 'open'")
    .bind(at ? nextTextingTime(at, timezone) : null, conversation.id)
    .run()
}

const optOutStatements = (db: D1Database, clientId: number, number: string) => [
  db.prepare('INSERT INTO opt_outs (client_id, number) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(clientId, number),
  db
    .prepare("UPDATE conversations SET status = 'opted_out', next_followup_at = NULL WHERE client_id = ? AND customer_number = ?")
    .bind(clientId, number),
]
export const optOut = (db: D1Database, clientId: number, number: string) =>
  db.batch(optOutStatements(db, clientId, number))

/** Logs the call and sends the first text unless a skip rule applies. Returns whether a text went out. */
export async function handleMissedCall(env: Env, client: Client, from: string, callSid: string) {
  const logged = await env.DB.prepare(
    'INSERT INTO calls (client_id, from_number, twilio_call_sid) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
  )
    .bind(client.id, from, callSid)
    .run()
  if (!logged.meta.changes) return false // Twilio retried a call we already handled

  // Some carriers forward calls with the business's own number as the caller.
  const ignored = [...JSON.parse(client.ignore_numbers), client.business_phone, client.twilio_number]
  if (!client.active || !canText(from) || ignored.includes(from)) return false

  const recent = await env.DB.prepare(
    `SELECT 1 FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE c.client_id = ? AND c.customer_number = ? AND m.direction = 'out' AND m.created_at > unixepoch() - 12 * 3600`,
  )
    .bind(client.id, from)
    .first()
  if (recent || (await isOptedOut(env.DB, client.id, from))) return false

  await env.DB.prepare(
    "UPDATE conversations SET status = 'closed', next_followup_at = NULL WHERE client_id = ? AND customer_number = ? AND status = 'open'",
  )
    .bind(client.id, from)
    .run()
  const conversation = await newConversation(env.DB, client.id, from)
  try {
    await textCustomer(env, client, conversation, firstText(client))
  } catch (e) {
    console.error({ message: 'first text failed', client: client.id, error: String(e) })
    await unreachable(env, client, conversation)
    return false
  }
  await scheduleFollowUp(env, client, conversation)
  return true
}

/** Our text can't reach this customer, often because it's a landline. The owner has to call them. */
async function unreachable(env: Env, client: Client, conversation: Conversation) {
  const first = await env.DB.prepare(
    "UPDATE conversations SET status = 'handed_off', next_followup_at = NULL WHERE id = ? AND status = 'open'",
  )
    .bind(conversation.id)
    .run()
  if (first.meta.changes) await alertOwner(env, client, conversation, 'undeliverable')
}

/** Twilio accepted a text but the carrier later refused it. */
export async function handleDeliveryFailure(env: Env, client: Client, sid: string, errorCode: number) {
  const conversationId = await env.DB.prepare('UPDATE messages SET error_code = ? WHERE twilio_sid = ? RETURNING conversation_id')
    .bind(errorCode, sid)
    .first<number>('conversation_id')
  if (conversationId) return unreachable(env, client, (await getConversation(env.DB, conversationId))!)
  await env.DB.prepare('UPDATE alerts SET error = ? WHERE sms_sid = ?')
    .bind(`The owner's text was not delivered (Twilio error ${errorCode}).`, sid)
    .run()
}

/**
 * Saves a customer's text and handles STOP, START and HELP. `optOutType` is set when Twilio already replied.
 * Returns what `respond` should answer, or null if nothing needs an answer.
 */
export async function handleInboundText(
  env: Env,
  client: Client,
  from: string,
  body: string,
  sid: string,
  optOutType?: string,
) {
  if (!canText(from)) return null // short codes and foreign senders
  const word = body.trim().toUpperCase()
  const stop = optOutType === 'STOP' || STOP_WORDS.includes(word)
  const start = optOutType === 'START' || START_WORDS.includes(word)
  const keyword = stop || start || word === 'HELP' || optOutType === 'HELP'
  const existing = await latestConversation(env.DB, client.id, from)
  // Staff, and an owner answering an alert, aren't customers.
  const staff = JSON.parse(client.ignore_numbers).includes(from) || (from === client.owner_mobile && !existing)
  if (staff && !keyword) return null

  const conversation =
    existing ?? (await newConversation(env.DB, client.id, from))
  const statements = [
    env.DB.prepare(
      "INSERT INTO messages (conversation_id, direction, body, twilio_sid) VALUES (?, 'in', ?, ?) ON CONFLICT DO NOTHING RETURNING id",
    ).bind(conversation.id, body, sid),
    env.DB.prepare('UPDATE conversations SET last_inbound_at = unixepoch(), next_followup_at = NULL WHERE id = ?').bind(
      conversation.id,
    ),
  ]
  // Same transaction as the message, so a STOP can't be saved without taking effect.
  if (stop) {
    statements.push(...optOutStatements(env.DB, client.id, from))
  } else if (start) {
    statements.push(
      env.DB.prepare('DELETE FROM opt_outs WHERE client_id = ? AND number = ?').bind(client.id, from),
      env.DB.prepare("UPDATE conversations SET status = 'open' WHERE id = ? AND status = 'opted_out'").bind(conversation.id),
    )
  }
  if (keyword) {
    statements.push(
      env.DB.prepare(
        'UPDATE conversations SET handled_message_id = (SELECT max(id) FROM messages WHERE conversation_id = ?1) WHERE id = ?1',
      ).bind(conversation.id),
    )
  }
  const [saved] = await env.DB.batch<{ id: number }>(statements)
  const messageId = saved.results[0]?.id
  if (!messageId) return null // Twilio retried a text we already handled

  if (word === 'HELP' && !optOutType) {
    const help = `${client.business_name}: reply STOP to opt out. For help call ${formatPhone(client.business_phone)}.`
    try {
      await textCustomer(env, client, conversation, help)
    } catch (e) {
      console.error({ message: 'HELP reply failed', client: client.id, error: String(e) })
    }
  }
  return keyword ? null : { conversationId: conversation.id, messageId }
}

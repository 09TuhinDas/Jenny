import type { Client } from './clients'
import { sendSms } from './twilio'

export type Conversation = {
  id: number
  client_id: number
  customer_number: string
  status: string
  created_at: number
}
export type Message = { id: number; direction: 'in' | 'out'; body: string; provider: string | null; created_at: number }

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
export async function textCustomer(env: Env, client: Client, conversation: Conversation, body: string) {
  if (await isOptedOut(env.DB, client.id, conversation.customer_number)) return false
  const sid = await sendSms(env, client.twilio_number, conversation.customer_number, body)
  await env.DB.prepare(
    "INSERT INTO messages (conversation_id, direction, body, twilio_sid, provider) VALUES (?, 'out', ?, ?, 'system')",
  )
    .bind(conversation.id, body, sid)
    .run()
  return true
}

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

  try {
    return await textCustomer(env, client, await newConversation(env.DB, client.id, from), firstText(client))
  } catch (e) {
    console.error({ message: 'first text failed', client: client.id, error: String(e) })
    return false
  }
}

/** Saves a customer's text and handles STOP, START and HELP. `optOutType` is set when Twilio already replied. */
export async function handleInboundText(
  env: Env,
  client: Client,
  from: string,
  body: string,
  sid: string,
  optOutType?: string,
) {
  const conversation =
    (await latestConversation(env.DB, client.id, from)) ?? (await newConversation(env.DB, client.id, from))
  const word = body.trim().toUpperCase()
  const statements = [
    env.DB.prepare(
      "INSERT INTO messages (conversation_id, direction, body, twilio_sid) VALUES (?, 'in', ?, ?) ON CONFLICT DO NOTHING",
    ).bind(conversation.id, body, sid),
    env.DB.prepare('UPDATE conversations SET last_inbound_at = unixepoch() WHERE id = ?').bind(conversation.id),
  ]
  // Same transaction as the message, so a STOP can't be saved without taking effect.
  if (optOutType === 'STOP' || STOP_WORDS.includes(word)) {
    statements.push(
      env.DB.prepare('INSERT INTO opt_outs (client_id, number) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(client.id, from),
      env.DB.prepare(
        "UPDATE conversations SET status = 'opted_out', next_followup_at = NULL WHERE client_id = ? AND customer_number = ?",
      ).bind(client.id, from),
    )
  } else if (optOutType === 'START' || START_WORDS.includes(word)) {
    statements.push(
      env.DB.prepare('DELETE FROM opt_outs WHERE client_id = ? AND number = ?').bind(client.id, from),
      env.DB.prepare("UPDATE conversations SET status = 'open' WHERE id = ? AND status = 'opted_out'").bind(conversation.id),
    )
  }
  const [saved] = await env.DB.batch(statements)
  if (!saved.meta.changes) return // Twilio retried a text we already handled

  if (word === 'HELP' && !optOutType) {
    const help = `${client.business_name}: reply STOP to opt out. For help call ${client.business_phone}.`
    try {
      await textCustomer(env, client, conversation, help)
    } catch (e) {
      console.error({ message: 'HELP reply failed', client: client.id, error: String(e) })
    }
  }
}

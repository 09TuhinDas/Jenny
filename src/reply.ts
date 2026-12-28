import { type AiReply, FIELDS, askAi, scriptedReply, soundsLikeEmergency } from './ai'
import { alertOwner } from './alerts'
import { type Client, formatPhone } from './clients'
import { type Conversation, getConversation, getMessages, optOut, scheduleFollowUp, textCustomer } from './conversations'
import { bookSlot, findSlots, usesCalendar } from './google'
import { formatWhen } from './time'

const MAX_AI_TURNS = 10
const MAX_FORWARDED = 10
const ACKNOWLEDGED = "Got it. I've passed this on to the team."
const SMALL_TALK = /^\W*(ok(ay)?|k|thanks?( you)?( so much)?|thx|ty|great|perfect|cool|sounds good|got it|will do|yes|yep)?\W*$/i

const setStatus = (env: Env, id: number, status: string) =>
  env.DB.prepare('UPDATE conversations SET status = ?, next_followup_at = NULL WHERE id = ?').bind(status, id).run()

/**
 * Answers whatever the customer has written since our last reply. With `messageId`, does nothing if a newer
 * text has arrived, because that text's own call will answer both.
 */
export async function respond(env: Env, client: Client, conversationId: number, messageId?: number) {
  if (!client.active) return
  const conversation = await getConversation(env.DB, conversationId)
  if (!conversation || conversation.status === 'opted_out') return
  const history = await getMessages(env.DB, conversationId)
  const unread = history.filter((m) => m.direction === 'in' && m.id > conversation.handled_message_id)
  const newest = unread.at(-1)
  if (!newest || (messageId && newest.id !== messageId)) return

  // Whoever moves the marker first answers, so the webhook and the cron job can't both reply.
  const claim = await env.DB.prepare('UPDATE conversations SET handled_message_id = ? WHERE id = ? AND handled_message_id = ?')
    .bind(newest.id, conversationId, conversation.handled_message_id)
    .run()
  if (!claim.meta.changes) return

  try {
    await answer(env, client, conversation, unread.map((m) => m.body).join('\n'))
  } catch (e) {
    console.error({ message: 'reply failed', conversation: conversationId, error: String(e) })
    // Let the cron job try again, unless the customer already got a reply.
    await env.DB.prepare(
      `UPDATE conversations SET handled_message_id = ? WHERE id = ? AND NOT EXISTS
       (SELECT 1 FROM messages WHERE conversation_id = conversations.id AND direction = 'out' AND id > ?)`,
    )
      .bind(conversation.handled_message_id, conversationId, newest.id)
      .run()
  }
}

async function answer(env: Env, client: Client, conversation: Conversation, said: string) {
  const { id } = conversation
  /** Texts the customer. If that fails, hands the lead to the owner and returns false. */
  const say = async (body: string, provider: 'groq' | 'script' | 'system') => {
    try {
      return await textCustomer(env, client, conversation, body, provider)
    } catch (e) {
      console.error({ message: 'text failed', conversation: id, error: String(e) })
      await setStatus(env, id, 'handed_off')
      await alertOwner(env, client, conversation, 'undeliverable')
      return false
    }
  }

  if (soundsLikeEmergency(said)) return emergency()

  if (conversation.status !== 'open') {
    if (SMALL_TALK.test(said)) return
    const forwarded = await env.DB.prepare("SELECT count(*) AS n FROM alerts WHERE conversation_id = ? AND kind = 'message'")
      .bind(id)
      .first<number>('n')
    if (forwarded! >= MAX_FORWARDED) return
    await alertOwner(env, client, conversation, 'message', `They wrote: ${said}`)
    if (!forwarded) await say(ACKNOWLEDGED, 'system')
    return
  }

  if (conversation.ai_turns >= MAX_AI_TURNS) return handOff()

  let slots: number[] = JSON.parse(conversation.offered_slots ?? '[]')
  const calendar = usesCalendar(env, client)
  if (!calendar) slots = []
  const picked = slots[Number(said.match(/^\W*(?:option |number |#)?([123])\W*$/i)?.[1]) - 1]
  if (picked) return book(picked)

  const history = await getMessages(env.DB, id)
  const fromAi = await askAi(env, client, conversation, history, slots)
  const result: AiReply = fromAi ?? scriptedReply(conversation, said)
  const provider = fromAi ? 'groq' : 'script'
  for (const field of FIELDS) conversation[field] = result.fields[field] ?? conversation[field]
  await env.DB.prepare(
    `UPDATE conversations SET ai_turns = ai_turns + 1, ${FIELDS.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`,
  )
    .bind(...FIELDS.map((f) => conversation[f]), id)
    .run()

  if (result.intent === 'emergency') return emergency()
  if (result.intent === 'stop') return optOut(env.DB, client.id, conversation.customer_number)
  if (result.intent === 'human') return handOff(result.reply)

  const chosen = slots[(result.slot ?? 0) - 1]
  if (chosen) return book(chosen)

  const located = !!conversation.issue && !!conversation.address
  if (located && calendar && !slots.length && (await offerSlots())) return leadAlert()

  // With a name we have everything. Without one, trust the assistant or script when it says it is done.
  const complete = located && !!conversation.preferred_window && (!!conversation.name || result.intent === 'booked_request')
  if (complete) return request(result.reply)

  const fallback = scriptedReply(conversation, '').reply || 'Is there anything else the team should know?'
  if (await say(result.reply || fallback, provider)) await scheduleFollowUp(env, client, conversation)
  if (located) await leadAlert()

  async function emergency() {
    await setStatus(env, id, 'handed_off')
    await say(
      'This could be an emergency. Please leave the house now, then call 911 or your gas company from outside. ' +
        `We're alerting ${client.business_name} right away.`,
      'system',
    )
    conversation.issue ??= said.slice(0, 160)
    conversation.urgency = 'emergency'
    await env.DB.prepare('UPDATE conversations SET issue = ?, urgency = ? WHERE id = ?')
      .bind(conversation.issue, conversation.urgency, id)
      .run()
    await alertOwner(env, client, conversation, 'emergency', `They wrote: ${said}`)
  }

  async function handOff(reply?: string) {
    await setStatus(env, id, 'handed_off')
    const fixed = `Thanks. I've asked the ${client.business_name} team to get back to you. If it can't wait, call ${formatPhone(client.business_phone)}.`
    await say(reply || fixed, reply ? provider : 'system')
    await alertOwner(env, client, conversation, 'human')
  }

  async function request(reply?: string) {
    await setStatus(env, id, 'booked_request')
    const fixed = `Thanks${conversation.name ? `, ${conversation.name}` : ''}. I've passed your request to ${client.business_name}. The team will confirm the time with you here.`
    const usable = !!reply && /confirm/i.test(reply)
    await say(usable ? reply : fixed, usable ? provider : 'system')
    await alertOwner(env, client, conversation, 'booked_request')
  }

  /** One early alert per conversation, so the owner hears about a lead that goes quiet. */
  async function leadAlert() {
    const first = await env.DB.prepare('UPDATE conversations SET lead_alerted_at = unixepoch() WHERE id = ? AND lead_alerted_at IS NULL')
      .bind(id)
      .run()
    if (first.meta.changes) await alertOwner(env, client, conversation, 'lead')
  }

  /** Offers open times from the calendar. Returns false if there are none, so the normal questions carry on. */
  async function offerSlots(intro = 'Here are our next open times') {
    let open: number[] = []
    try {
      open = await findSlots(env, client)
    } catch (e) {
      console.error({ message: 'calendar lookup failed', client: client.id, error: String(e) })
    }
    if (!open.length) return false
    // A time mentioned before the offer shouldn't count as an answer to it.
    await env.DB.prepare('UPDATE conversations SET offered_slots = ?, preferred_window = NULL WHERE id = ?')
      .bind(JSON.stringify(open), id)
      .run()
    const list = open.map((s, i) => `${i + 1}) ${formatWhen(s, client.timezone)}`).join('\n')
    const example = open.length === 1 ? '1' : `1 to ${open.length}`
    if (await say(`${intro}:\n${list}\nReply ${example}, or tell me a time that suits you better.`, 'system')) {
      await scheduleFollowUp(env, client, conversation)
    }
    return true
  }

  async function book(start: number) {
    const when = formatWhen(start, client.timezone)
    try {
      if (!(await bookSlot(env, client, conversation, start))) {
        if (await offerSlots('Sorry, that time was just taken. Here is what is still open')) return
        return request()
      }
    } catch (e) {
      console.error({ message: 'calendar booking failed', conversation: id, error: String(e) })
      conversation.preferred_window = when
      await env.DB.prepare('UPDATE conversations SET preferred_window = ? WHERE id = ?').bind(when, id).run()
      return request()
    }
    await setStatus(env, id, 'booked')
    await say(`You're booked with ${client.business_name} for ${when}. If anything changes, reply here or call ${formatPhone(client.business_phone)}.`, 'system')
    await alertOwner(env, client, conversation, 'booked', when)
  }
}

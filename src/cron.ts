import { type Alert, deliver } from './alerts'
import { type Client, formatPhone, getClient } from './clients'
import { type Conversation, scheduleFollowUp, textCustomer } from './conversations'
import { sendEmail, type Report, reportHtml, reportText } from './email'
import { respond } from './reply'
import { local, nextTextingTime, now } from './time'
import { isSimulating } from './twilio'

/** Sends the next reminder for a conversation. Used by the cron job and the simulator. */
export async function followUp(env: Env, client: Client, conversation: Conversation) {
  // Moving the stage first means a crash skips a reminder instead of sending it twice.
  const claim = await env.DB.prepare(
    "UPDATE conversations SET followup_stage = followup_stage + 1, next_followup_at = NULL WHERE id = ? AND followup_stage = ? AND status = 'open'",
  )
    .bind(conversation.id, conversation.followup_stage)
    .run()
  if (!claim.meta.changes) return
  const body =
    conversation.followup_stage === 0
      ? `Still need help with your heating or AC? Reply here and ${client.business_name} will get you taken care of.`
      : `Hi, it's ${client.business_name} again. If you still need help, reply here or call ${formatPhone(client.business_phone)}. This is our last reminder.`
  if (await textCustomer(env, client, conversation, body)) {
    await scheduleFollowUp(env, client, { ...conversation, followup_stage: conversation.followup_stage + 1 })
  }
}

export const NOT_A_TEST = (column: string) => `${column} NOT LIKE '+1___55501__'`

export async function weeklyReport(env: Env, client: Client, includeTests: boolean): Promise<Report> {
  const since = now() - 7 * 86400
  const real = (column: string) => (includeTests ? '1' : NOT_A_TEST(column))
  const mine = `client_id = ?1 AND ${real('customer_number')}`
  const [counts, leads] = await env.DB.batch<Record<string, never>>([
    env.DB.prepare(
      `SELECT
        (SELECT count(*) FROM calls WHERE client_id = ?1 AND created_at > ?2 AND ${real('from_number')}) AS calls,
        (SELECT count(*) FROM messages WHERE direction = 'out' AND created_at > ?2
          AND conversation_id IN (SELECT id FROM conversations WHERE ${mine})) AS texts,
        (SELECT count(DISTINCT customer_number) FROM conversations WHERE last_inbound_at > ?2 AND ${mine}) AS replied,
        (SELECT count(*) FROM bookings WHERE created_at > ?2
          AND conversation_id IN (SELECT id FROM conversations WHERE ${mine})) AS booked`,
    ).bind(client.id, since),
    env.DB.prepare(
      `SELECT customer_number, name, issue, status FROM conversations
       WHERE last_inbound_at > ?2 AND issue IS NOT NULL AND ${mine} ORDER BY id DESC LIMIT 25`,
    ).bind(client.id, since),
  ])
  const n = counts.results[0] as unknown as { calls: number; texts: number; replied: number; booked: number }
  const day = (ts: number) =>
    new Date(ts * 1000).toLocaleDateString('en-US', { timeZone: client.timezone, month: 'long', day: 'numeric' })
  return {
    business: client.business_name,
    period: `${day(since)} to ${day(now())}`,
    ...n,
    revenue: n.booked * client.avg_job_value,
    leads: (leads.results as unknown as Conversation[]).map((c) => ({
      who: `${c.name ? `${c.name}, ` : ''}${formatPhone(c.customer_number)}`,
      issue: c.issue!,
      status: STATUS_LABELS[c.status] ?? c.status,
    })),
  }
}

export const STATUS_LABELS: Record<string, string> = {
  open: 'In progress',
  handed_off: 'With the team',
  booked_request: 'Visit requested',
  booked: 'Booked',
  closed: 'Closed',
  opted_out: 'Opted out',
}

export async function sendReport(env: Env, client: Client, to: { to: string; cc?: string }, test: boolean) {
  const report = await weeklyReport(env, client, test)
  const calls = `${report.calls} missed ${report.calls === 1 ? 'call' : 'calls'}`
  return sendEmail(env, {
    ...to,
    subject: `${test ? '[Test] ' : ''}${client.business_name}: ${calls}, ${report.booked} booked this week`,
    text: reportText(report),
    html: await reportHtml(report),
    key: test ? crypto.randomUUID() : `report-${client.id}-${local(now(), client.timezone).date}`,
  })
}

async function reportsDue(env: Env) {
  if (isSimulating(env)) return []
  // Clients who haven't gone live have no calls yet, so they get no empty report.
  const { results } = await env.DB.prepare(
    `SELECT * FROM clients c WHERE active = 1 AND coalesce(last_report_on, '') < date('now', '-1 day')
     AND EXISTS (SELECT 1 FROM calls WHERE client_id = c.id AND ${NOT_A_TEST('from_number')})`,
  ).all<Client & { last_report_on: string | null }>()
  const due = results.filter((client) => {
    const { day, hour, date } = local(now(), client.timezone)
    return day === 'mon' && hour >= 8 && client.last_report_on !== date
  })
  return due.slice(0, 5)
}

/** Runs every 5 minutes. Batches are small to stay inside the free plan's 50 outgoing requests per run. */
export async function runCron(env: Env) {
  const each = async <T>(name: string, items: T[], work: (item: T) => Promise<unknown>) => {
    for (const item of items) {
      try {
        await work(item)
      } catch (e) {
        console.error({ message: `cron: ${name} failed`, error: String(e) })
      }
    }
  }
  const clientOf = async (id: number) => (await getClient(env.DB, String(id)))!

  // Customers whose text never got an answer, for example because the Worker was restarted mid-reply.
  const unanswered = await env.DB.prepare(
    `SELECT id, client_id FROM conversations c WHERE last_inbound_at BETWEEN unixepoch() - 1800 AND unixepoch() - 60
     AND status <> 'opted_out' AND EXISTS
     (SELECT 1 FROM messages WHERE conversation_id = c.id AND direction = 'in' AND id > c.handled_message_id) LIMIT 4`,
  ).all<Conversation>()
  await each('reply', unanswered.results, async (c) => respond(env, await clientOf(c.client_id), c.id))

  const due = await env.DB.prepare(
    `SELECT c.* FROM conversations c JOIN clients ON clients.id = c.client_id AND clients.active = 1
     WHERE next_followup_at <= unixepoch() AND status = 'open' ORDER BY next_followup_at LIMIT 10`,
  ).all<Conversation>()
  await each('follow-up', due.results, async (c) => {
    const client = await clientOf(c.client_id)
    const allowed = nextTextingTime(now(), client.timezone)
    if (allowed <= now()) return followUp(env, client, c)
    await env.DB.prepare('UPDATE conversations SET next_followup_at = ? WHERE id = ?').bind(allowed, c.id).run()
  })

  const unsent = await env.DB.prepare(
    `SELECT a.*, c.client_id, c.customer_number FROM alerts a JOIN conversations c ON c.id = a.conversation_id
     WHERE a.created_at BETWEEN unixepoch() - 86400 AND unixepoch() - 60
     AND (a.sms_sid IS NULL OR a.email_id IS NULL) AND a.attempts < 6 ORDER BY a.id LIMIT 5`,
  ).all<Alert & { client_id: number; customer_number: string }>()
  await each('alert', unsent.results, async (a) => deliver(env, await clientOf(a.client_id), a.customer_number, a))

  await each('report', await reportsDue(env), async (client) => {
    await sendReport(env, client, { to: client.owner_email, cc: env.ADMIN_EMAIL }, false)
    await env.DB.prepare('UPDATE clients SET last_report_on = ? WHERE id = ?')
      .bind(local(now(), client.timezone).date, client.id)
      .run()
  })
}

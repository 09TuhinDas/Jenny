import type { Child } from 'hono/jsx'

type Email = { to: string; cc?: string; subject: string; text: string; html?: string; key: string }

/** Sends through Resend. `key` makes a retry of the same email safe. Throws if it wasn't accepted. */
export async function sendEmail(env: Env, { to, cc, subject, text, html, key }: Email): Promise<string> {
  if (!env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set')
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ from: 'Jenisys <notify@notify.jenisys.in>', to, cc, reply_to: env.CONTACT_EMAIL, subject, text, html }),
    signal: AbortSignal.timeout(8000),
  })
  const data = await res.json<{ id?: string; message?: string }>().catch(() => null)
  if (!res.ok || !data?.id) throw new Error(`Resend refused the email (HTTP ${res.status}: ${data?.message ?? 'no reason'})`)
  return data.id
}

export type Report = {
  business: string
  period: string
  calls: number
  texts: number
  replied: number
  booked: number
  revenue: number
  leads: { who: string; issue: string; status: string }[]
}

const dollars = (n: number) => `$${n.toLocaleString('en-US')}`
const rows = (r: Report): [string, string][] => [
  ['Missed calls', String(r.calls)],
  ['Texts sent', String(r.texts)],
  ['Customers who replied', String(r.replied)],
  ['Visits booked', String(r.booked)],
]

export const reportText = (r: Report) =>
  [
    `${r.business}, ${r.period}`,
    '',
    ...rows(r).map(([label, value]) => `${label}: ${value}`),
    `Revenue recovered (estimate): ${dollars(r.revenue)}`,
    '',
    r.leads.length ? 'This week’s leads' : 'No leads this week.',
    ...r.leads.map((l) => `- ${l.who}: ${l.issue} (${l.status})`),
  ].join('\n')

const cell = 'padding:10px 0;border-bottom:1px solid #d5dfe1;font-size:16px;'
const Row = ({ children, value }: { children: Child; value: string }) => (
  <tr>
    <td style={cell}>{children}</td>
    <td style={`${cell}text-align:right;font-weight:600;`}>{value}</td>
  </tr>
)

/** Tables and inline styles, because email clients support little else. */
export const reportHtml = (r: Report) =>
  (
    <div style="background:#edf2f3;padding:24px 12px;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#14323b;">
      <div style="max-width:560px;margin:0 auto;background:#ffffff;border-top:6px solid #14323b;padding:28px;">
        <p style="margin:0;font-size:15px;color:#48626a;">{r.period}</p>
        <h1 style="margin:4px 0 20px;font-size:24px;line-height:1.25;">{r.business}: your missed calls this week</h1>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          {rows(r).map(([label, value]) => <Row value={value}>{label}</Row>)}
          <Row value={dollars(r.revenue)}>Revenue recovered (estimate)</Row>
        </table>
        <p style="font-size:14px;color:#48626a;">The estimate is visits booked multiplied by your average job value.</p>
        <h2 style="margin:28px 0 8px;font-size:18px;">Leads</h2>
        {r.leads.length === 0 && <p>No leads this week.</p>}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          {r.leads.map((l) => (
            <tr>
              <td style={cell}><strong>{l.who}</strong><br />{l.issue}</td>
              <td style={`${cell}text-align:right;`}>{l.status}</td>
            </tr>
          ))}
        </table>
      </div>
    </div>
  ).toString()

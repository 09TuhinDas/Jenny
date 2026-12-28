import type { Child } from 'hono/jsx'
import type { Alert } from './alerts'
import { CHECKLIST, type Client, DAYS, type Form, TIMEZONES, formatPhone } from './clients'
import { type Conversation, type Message, fullAddress } from './conversations'
import { STATUS_LABELS } from './cron'
import { Layout } from './layout'
import { formatWhen } from './time'

export const LoginPage = ({ error }: { error?: string }) => (
  <Layout title="Log in">
    <form method="post">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus />
      {error && <p class="error" role="alert">{error}</p>}
      <div class="actions"><button class="main">Log in</button></div>
    </form>
  </Layout>
)

const setupSteps = (client: Client) => {
  const done: string[] = JSON.parse(client.checklist)
  return [
    { key: 'number', label: 'Twilio number saved', done: !!client.twilio_number },
    ...Object.entries(CHECKLIST).map(([key, label]) => ({ key, label, done: done.includes(key) })),
  ]
}

export type ClientRow = Client & { calls: number; replied: number; booked: number }
export type Problem = { text: string; href?: string }

export const ClientsPage = ({ clients, simulating, problems }: { clients: ClientRow[]; simulating: boolean; problems: Problem[] }) => (
  <Layout title="Clients" nav="clients" wide>
    {simulating && (
      <p class="notice">Simulate mode is on. Texts and alerts are saved here but not sent. <a href="/admin/setup">See what's left to set up</a>.</p>
    )}
    {problems.length > 0 && (
      <div class="notice bad">
        <strong>Needs attention, last 7 days</strong>
        <ul>
          {problems.map((p) => <li>{p.text}{p.href && <> <a href={p.href}>Open</a></>}</li>)}
        </ul>
      </div>
    )}
    {clients.length === 0 ? (
      <p>Add your first client to try the simulator. You don't need a Twilio number yet.</p>
    ) : (
      <div class="scroll">
        <table>
          <thead>
            <tr>
              <th>Business</th>
              <th>Status</th>
              <th>Setup</th>
              <th class="num">Missed calls, 7 days</th>
              <th class="num">Replied</th>
              <th class="num">Booked</th>
            </tr>
          </thead>
          <tbody>
            {clients.map((client) => {
              const left = setupSteps(client).filter((s) => !s.done).length
              return (
                <tr>
                  <td><a href={`/admin/clients/${client.id}`}>{client.business_name}</a></td>
                  <td>{client.active ? 'Active' : 'Paused'}</td>
                  <td>{left ? `${left} ${left === 1 ? 'step' : 'steps'} left` : 'Done'}</td>
                  <td class="num">{client.calls}</td>
                  <td class="num">{client.replied}</td>
                  <td class="num">{client.booked}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )}
    <div class="actions"><a class="button" href="/admin/clients/new">Add client</a></div>
  </Layout>
)

type FormProps = { form: Form; errors: Form }

const Field = (props: FormProps & { name: string; label: string; hint?: string; type?: string; rows?: number; required?: boolean }) => {
  const { form, errors, name, label, hint, rows, type = 'text', required } = props
  const attrs = {
    id: name,
    name,
    required,
    'aria-invalid': errors[name] ? ('true' as const) : undefined,
    'aria-describedby': errors[name] || hint ? `${name}-note` : undefined,
  }
  return (
    <div>
      <label for={name}>{label}</label>
      {rows ? <textarea {...attrs} rows={rows}>{form[name]}</textarea> : <input {...attrs} type={type} value={form[name]} />}
      <div id={`${name}-note`}>
        {hint && <p class="hint">{hint}</p>}
        {errors[name] && <p class="error">{errors[name]}</p>}
      </div>
    </div>
  )
}

const ClientForm = (f: FormProps) => (
  <form method="post">
    {Object.keys(f.errors).length > 0 && <p class="notice bad" role="alert">Not saved. Fix the fields marked below.</p>}
    <fieldset>
      <legend>Business</legend>
      <Field {...f} name="business_name" label="Business name" required />
      <div class="pair">
        <Field {...f} name="business_phone" label="Business phone" type="tel" required hint="The number customers already call." />
        <Field {...f} name="twilio_number" label="Twilio number" type="tel" hint="Leave blank until you have bought one." />
      </div>
    </fieldset>
    <fieldset>
      <legend>Owner</legend>
      <Field {...f} name="owner_name" label="Owner name" required />
      <div class="pair">
        <Field {...f} name="owner_mobile" label="Owner mobile" type="tel" required hint="Lead alerts are texted here." />
        <Field {...f} name="owner_email" label="Owner email" type="email" required hint="Alerts and the weekly report." />
      </div>
    </fieldset>
    <fieldset>
      <legend>Hours</legend>
      <label for="timezone">Timezone</label>
      <select id="timezone" name="timezone">
        {Object.entries(TIMEZONES).map(([tz, name]) => <option value={tz} selected={tz === f.form.timezone}>{name}</option>)}
      </select>
      {f.errors.timezone && <p class="error">{f.errors.timezone}</p>}
      <p class="hint">Leave both times blank on days they are closed.</p>
      {DAYS.map((day) => (
        <div class="hours">
          <span>{day[0].toUpperCase() + day.slice(1)}</span>
          <input type="time" name={`${day}_open`} value={f.form[`${day}_open`]} aria-label={`${day} opens`} />
          <input type="time" name={`${day}_close`} value={f.form[`${day}_close`]} aria-label={`${day} closes`} />
        </div>
      ))}
      {f.errors.hours && <p class="error">{f.errors.hours}</p>}
    </fieldset>
    <fieldset>
      <legend>What the assistant knows</legend>
      <Field {...f} name="services" label="Services" rows={2} hint="For example: AC repair, furnace repair, tune-ups." />
      <Field {...f} name="service_area" label="Service area" rows={2} hint="ZIP codes and cities. The assistant tells people outside it that the team will check." />
      <Field {...f} name="emergency_policy" label="Emergency policy" rows={2} hint="For example: 24/7 for no heat below freezing." />
      <Field {...f} name="ai_notes" label="Extra notes" rows={3} hint="Anything else it should know. Leave out prices: it is not allowed to quote them." />
    </fieldset>
    <fieldset>
      <legend>Booking</legend>
      <label for="booking_mode">How visits get booked</label>
      <select id="booking_mode" name="booking_mode">
        <option value="request">Owner confirms each visit from a link</option>
        <option value="calendar" selected={f.form.booking_mode === 'calendar'}>Customer picks an open time from Google Calendar</option>
      </select>
      <p class="hint">Calendar booking starts once the calendar is connected. Until then the owner confirms.</p>
      <div class="pair">
        <Field {...f} name="job_length_minutes" label="Visit length in minutes" type="number" required />
        <Field {...f} name="avg_job_value" label="Average job value in US dollars" type="number" required hint="For the estimate in the weekly report." />
      </div>
      <Field {...f} name="ignore_numbers" label="Numbers to ignore" rows={3} hint="Staff and suppliers, one per line. They never get a text." />
    </fieldset>
    <button class="main">Save client</button>
  </form>
)

export const NewClientPage = (f: FormProps) => (
  <Layout title="Add client" nav="clients">
    <ClientForm {...f} />
  </Layout>
)

type ClientPageProps = FormProps & {
  client: Client
  appUrl: string
  notice?: { text: string; bad?: boolean }
  calendar: { ready: boolean; link: string }
}

export const ClientPage = ({ client, notice, appUrl, calendar, ...f }: ClientPageProps) => {
  const base = `/admin/clients/${client.id}`
  return (
    <Layout title={client.business_name} nav="clients" wide>
      {notice && <p class={`notice ${notice.bad ? 'bad' : 'good'}`} role="status">{notice.text}</p>}
      <div class="actions">
        <a class="button" href={`${base}/conversations`}>Conversations</a>
        <a class="button" href={`/admin/simulate?client=${client.id}`}>Simulate a missed call</a>
        <form method="post" action={`${base}/report`}><button>Send me a test report</button></form>
        <form method="post" action={`${base}/${client.active ? 'pause' : 'resume'}`}>
          <button>{client.active ? 'Pause client' : 'Resume client'}</button>
        </form>
      </div>
      {!client.active && <p class="notice bad">Paused. Missed calls are logged, but nobody gets a text.</p>}
      <div class="split">
        <div>
          <ClientForm {...f} />
        </div>
        <aside>
          <h2>Setup checklist</h2>
          <form method="post" action={`${base}/checklist`}>
            {setupSteps(client).map((step) => (
              <label class="check">
                <input type="checkbox" name="done" value={step.key} checked={step.done} disabled={step.key === 'number'} />
                <span>{step.label}</span>
              </label>
            ))}
            <div class="actions"><button>Save checklist</button></div>
          </form>

          <h2>Twilio webhooks</h2>
          <p class="hint">On this client's Twilio number, set both the main and the fallback address. Method: HTTP POST.</p>
          <p>A call comes in<br /><code>{appUrl}/twilio/voice</code></p>
          <p>A message comes in<br /><code>{appUrl}/twilio/sms</code></p>

          <h2>Google Calendar</h2>
          {client.google_tokens ? (
            <form method="post" action={`${base}/google/disconnect`}>
              <p>Connected.</p>
              <button>Disconnect calendar</button>
            </form>
          ) : calendar.ready ? (
            <>
              <p>Not connected.</p>
              <p><a class="button" href={calendar.link}>Connect calendar</a></p>
              <p class="hint">Or send the owner this link so they can sign in themselves. It works for 72 hours.</p>
              <p><code>{calendar.link}</code></p>
            </>
          ) : (
            <p class="hint">Optional. Add the Google keys on the <a href="/admin/setup">setup page</a> to use it.</p>
          )}

          <h2>Delete client</h2>
          <details>
            <summary>Delete {client.business_name} and all its data</summary>
            <p class="hint">
              Removes every call, conversation and booking for good. Use it within 90 days of a client leaving, as the
              privacy policy promises. Pause the client first.
            </p>
            <form method="post" action={`${base}/delete`}>
              <label for="confirm">Type the business name to confirm</label>
              <input id="confirm" name="confirm" autocomplete="off" required />
              <div class="actions"><button class="risk">Delete for good</button></div>
            </form>
          </details>
        </aside>
      </div>
    </Layout>
  )
}

export const ConversationsPage = ({ client, conversations }: { client: Client; conversations: Conversation[] }) => (
  <Layout title={`Conversations with ${client.business_name}`} nav="clients" wide>
    <p><a href={`/admin/clients/${client.id}`}>Back to {client.business_name}</a></p>
    {conversations.length === 0 ? (
      <p>No conversations yet. They start when someone's call is missed.</p>
    ) : (
      <div class="scroll">
        <table>
          <thead>
            <tr><th>Customer</th><th>Problem</th><th>Status</th><th>Started</th></tr>
          </thead>
          <tbody>
            {conversations.map((conv) => (
              <tr>
                <td><a href={`/admin/conversations/${conv.id}`}>{conv.name ?? formatPhone(conv.customer_number)}</a></td>
                <td>{conv.issue ?? 'Not given'}</td>
                <td>{STATUS_LABELS[conv.status]}</td>
                <td>{formatWhen(conv.created_at, client.timezone)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Layout>
)

export type ThreadItem =
  | { type: 'call'; at: number }
  | { type: 'message'; at: number; message: Message }
  | { type: 'alert'; at: number; alert: Alert }

const SENDERS: Record<string, string> = { groq: 'Assistant', script: 'Backup script' }

/** Linkifies only our own confirm links, so the simulator can open them. */
const AlertBody = ({ body }: { body: string }) => {
  const [before, link, after] = body.split(/(https?:\/\/\S+\/confirm\/\S+)/)
  return <p>{before}{link && <a href={link}>{link}</a>}{after}</p>
}

export const Thread = ({ items, client }: { items: ThreadItem[]; client: Client }) => (
  <ol class="thread">
    {items.map((item) => {
      const at = formatWhen(item.at, client.timezone)
      if (item.type === 'call') return <li class="event"><p>Missed call</p><p class="hint">{at}</p></li>
      if (item.type === 'alert') {
        return (
          <li class={`event ${item.alert.kind === 'booked' ? 'done' : ''}`}>
            <details>
              <summary>Owner alerted: {item.alert.subject}</summary>
              <AlertBody body={item.alert.sms} />
            </details>
            <p class="hint">{at}</p>
            {item.alert.error && <p class="error">{item.alert.error}</p>}
          </li>
        )
      }
      const { message: m } = item
      return (
        <li class={m.direction}>
          <p class="bubble">{m.body}</p>
          <p class="hint">{m.direction === 'in' ? 'Customer' : (SENDERS[m.provider ?? ''] ?? client.business_name)}, {at}</p>
          {m.error_code && <p class="error">Not delivered (Twilio error {m.error_code})</p>}
        </li>
      )
    })}
  </ol>
)

const Collected = ({ conversation }: { conversation: Conversation }) => (
  <dl>
    <dt>Status</dt><dd>{STATUS_LABELS[conversation.status]}</dd>
    <dt>Name</dt><dd>{conversation.name ?? 'Not given'}</dd>
    <dt>Problem</dt><dd>{conversation.issue ?? 'Not given'}</dd>
    <dt>Address</dt><dd>{fullAddress(conversation) || 'Not given'}</dd>
    <dt>Urgency</dt><dd>{conversation.urgency ?? 'Not given'}</dd>
    <dt>Asked for</dt><dd>{conversation.preferred_window ?? 'No time given'}</dd>
  </dl>
)

type ConversationProps = { client: Client; conversation: Conversation; thread: ThreadItem[]; draft?: string; error?: string }

export const ConversationPage = ({ client, conversation, thread, draft, error }: ConversationProps) => (
  <Layout title={conversation.name ?? formatPhone(conversation.customer_number)} nav="clients" wide>
    <p><a href={`/admin/clients/${client.id}/conversations`}>Back to conversations</a></p>
    <div class="split">
      <div>
        <Thread items={thread} client={client} />
        <form method="post">
          <label for="body">Send a text as {client.business_name}</label>
          <textarea id="body" name="body" rows={3} maxlength={1600} required aria-describedby="body-note">{draft}</textarea>
          <p class="hint" id="body-note">The assistant stops replying in this conversation once you send one.</p>
          {error && <p class="error" role="alert">{error}</p>}
          <div class="actions"><button class="main">Send text</button></div>
        </form>
      </div>
      <aside>
        <h2>Collected so far</h2>
        <dl><dt>Phone</dt><dd>{formatPhone(conversation.customer_number)}</dd></dl>
        <Collected conversation={conversation} />
        {conversation.status === 'handed_off' && (
          <form method="post" action={`/admin/conversations/${conversation.id}/reopen`}>
            <button>Let the assistant reply again</button>
          </form>
        )}
        <h2>Delete this customer</h2>
        <details>
          <summary>Delete their data for good</summary>
          <p class="hint">Use this when a customer asks. It removes their calls, texts and bookings with this client. An opt-out is kept.</p>
          <form method="post" action={`/admin/conversations/${conversation.id}/delete`}>
            <button class="risk">Delete customer data</button>
          </form>
        </details>
      </aside>
    </div>
  </Layout>
)

type SimulateProps = {
  clients: Client[]
  client: Client | null
  line: string
  number: string
  conversation: Conversation | null
  thread: ThreadItem[]
  heard?: string
}

export const SimulatePage = ({ clients, client, line, number, conversation, thread, heard }: SimulateProps) => {
  const who = client && (
    <>
      <input type="hidden" name="client" value={client.id} />
      <input type="hidden" name="line" value={line} />
    </>
  )
  return (
    <Layout title="Simulator" nav="simulator" wide>
      <p>This runs the real flow with a made-up caller. Nothing is sent to anyone.</p>
      {clients.length === 0 && <p class="notice"><a href="/admin/clients/new">Add a client</a> first.</p>}
      <div class="split">
        <div>
          {client ? (
            <>
              <h2 style="margin-top: 0">{client.business_name}, caller {formatPhone(number)}</h2>
              {!client.active && <p class="notice bad">This client is paused, so callers won't get a text.</p>}
              <div class="actions">
                <form method="post" action="/admin/simulate/call">{who}<button class={conversation ? undefined : 'main'}>Fake a missed call</button></form>
                {conversation?.status === 'open' && conversation.followup_stage < 2 && (
                  <form method="post" action="/admin/simulate/followup">{who}<button>Skip ahead to the next reminder</button></form>
                )}
              </div>
              {heard && <p class="notice" role="status">The caller hears: “{heard}”</p>}
              <Thread items={thread} client={client} />
              {conversation && (
                <form method="post" action="/admin/simulate/text">
                  {who}
                  <label for="body">Reply as the customer</label>
                  <textarea id="body" name="body" rows={2} required autofocus />
                  <div class="actions"><button class="main">Send reply</button></div>
                </form>
              )}
            </>
          ) : (
            <p>Choose a client and a caller to start.</p>
          )}
        </div>
        <aside>
          <h2>Who is calling</h2>
          <form method="get">
            <label for="client">Client</label>
            <select id="client" name="client" required>
              {clients.map((cl) => <option value={cl.id} selected={cl.id === client?.id}>{cl.business_name}</option>)}
            </select>
            <label for="line">Caller number, 100 to 199</label>
            <input id="line" name="line" type="number" min="100" max="199" value={line} aria-describedby="line-note" />
            <p class="hint" id="line-note">Use a different one to play a new customer.</p>
            <div class="actions"><button>Open</button></div>
          </form>
          {conversation && (
            <>
              <h2>Collected so far</h2>
              <Collected conversation={conversation} />
            </>
          )}
        </aside>
      </div>
    </Layout>
  )
}

export type SetupItem = { name: string; ok: boolean; needed: string; where: Child }

export const SetupPage = ({ items, simulating }: { items: SetupItem[]; simulating: boolean }) => (
  <Layout title="Setup" nav="setup" wide>
    <p>What this copy of the app has, and what it still needs. Values are never shown here.</p>
    <div class="scroll">
      <table>
        <thead>
          <tr><th>Setting</th><th>Status</th><th>What it's for</th><th>Where to get it</th></tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr>
              <td><code>{item.name}</code></td>
              <td>{item.ok ? 'Set' : <strong class="error">Missing</strong>}</td>
              <td>{item.needed}</td>
              <td>{item.where}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    <p>{simulating ? 'Simulate mode is on, so nothing is sent.' : 'The app is live: texts and emails are really sent.'} Change <code>SIMULATE</code> in <code>wrangler.jsonc</code> and deploy to switch.</p>
  </Layout>
)

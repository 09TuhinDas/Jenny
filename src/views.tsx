import type { Child, PropsWithChildren } from 'hono/jsx'
import { CHECKLIST, type Client, DAYS, type Form, TIMEZONES } from './clients'
import type { Conversation, Message } from './conversations'

const CSS = `
:root { color-scheme: light dark; --line: light-dark(#d5d9e0, #3a4150); --soft: light-dark(#f4f6f9, #1c212b);
  --accent: light-dark(#0b5cad, #7db8f5); --bad: light-dark(#b3261e, #ff9d94); }
* { box-sizing: border-box; }
body { font: 16px/1.5 system-ui, sans-serif; max-width: 48rem; margin: 0 auto; padding: 1rem; }
a { color: var(--accent); }
nav { display: flex; gap: 1rem; align-items: center; border-bottom: 1px solid var(--line); padding-bottom: .75rem; }
nav form { margin-left: auto; }
fieldset { border: 1px solid var(--line); border-radius: 8px; margin: 0 0 1rem; padding: 1rem; }
legend { font-weight: 600; padding: 0 .4rem; }
label { display: block; font-weight: 500; margin-top: .75rem; }
label.check { font-weight: 400; }
input:not([type=checkbox]), select, textarea { font: inherit; width: 100%; padding: .5rem; border: 1px solid var(--line); border-radius: 6px; }
button { font: inherit; padding: .5rem 1rem; border: 1px solid var(--line); border-radius: 6px; background: var(--soft); color: inherit; cursor: pointer; }
.row { display: grid; grid-template-columns: 3rem 1fr 1fr; gap: .5rem; align-items: center; margin-top: .4rem; }
.hint { font-size: .875rem; opacity: .8; margin: .1rem 0; }
.error { color: var(--bad); margin: .2rem 0; }
.table { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
blockquote { margin: .75rem 0; padding: .5rem .75rem; border-radius: 8px; background: var(--soft); max-width: 85%; overflow-wrap: anywhere; white-space: pre-wrap; }
blockquote.out { margin-left: auto; border: 1px solid var(--accent); }
th, td { text-align: left; padding: .5rem; border-bottom: 1px solid var(--line); }
`

export const Layout = ({ title, admin, children }: PropsWithChildren<{ title: string; admin?: boolean }>) => (
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{title} · Jenisys</title>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
    </head>
    <body>
      {admin && (
        <nav>
          <a href="/admin">Clients</a>
          <a href="/admin/clients/new">Add client</a>
          <a href="/admin/simulate">Simulator</a>
          <form method="post" action="/admin/logout">
            <button>Log out</button>
          </form>
        </nav>
      )}
      <main>
        <h1>{title}</h1>
        {children}
      </main>
    </body>
  </html>
)

export const LoginPage = ({ error }: { error?: string }) => (
  <Layout title="Log in">
    <form method="post">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus />
      {error && <p class="error" role="alert">{error}</p>}
      <p><button>Log in</button></p>
    </form>
  </Layout>
)

const setupSteps = (client: Client) => {
  const done: string[] = JSON.parse(client.checklist)
  return [
    { key: 'number', label: 'Twilio number set', done: !!client.twilio_number },
    ...Object.entries(CHECKLIST).map(([key, label]) => ({ key, label, done: done.includes(key) })),
  ]
}

export const ClientsPage = ({ clients, simulating }: { clients: Client[]; simulating: boolean }) => (
  <Layout title="Clients" admin>
    {simulating && <p><strong>Simulate mode is on.</strong> Texts are saved here but not sent.</p>}
    {clients.length === 0 ? (
      <p>No clients yet. <a href="/admin/clients/new">Add the first one</a>.</p>
    ) : (
      <div class="table">
        <table>
          <thead>
            <tr><th>Business</th><th>Twilio number</th><th>Setup</th><th>Status</th></tr>
          </thead>
          <tbody>
            {clients.map((client) => {
              const steps = setupSteps(client)
              return (
                <tr>
                  <td><a href={`/admin/clients/${client.id}`}>{client.business_name}</a></td>
                  <td>{client.twilio_number ?? 'Not set'}</td>
                  <td>{steps.filter((s) => s.done).length} of {steps.length}</td>
                  <td>{client.active ? 'Active' : 'Paused'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )}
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
    <>
      <label for={name}>{label}</label>
      {rows ? <textarea {...attrs} rows={rows}>{form[name]}</textarea> : <input {...attrs} type={type} value={form[name]} />}
      <div id={`${name}-note`}>
        {hint && <p class="hint">{hint}</p>}
        {errors[name] && <p class="error">{errors[name]}</p>}
      </div>
    </>
  )
}

const ClientForm = (f: FormProps) => (
  <form method="post">
    {Object.keys(f.errors).length > 0 && <p class="error" role="alert">Not saved. Fix the fields marked below.</p>}
    <fieldset>
      <legend>Business</legend>
      <Field {...f} name="business_name" label="Business name" required />
      <Field {...f} name="business_phone" label="Business phone" type="tel" required hint="The number customers already call." />
      <Field {...f} name="twilio_number" label="Twilio number" type="tel" hint="Leave blank until you have bought one." />
      <Field {...f} name="owner_name" label="Owner name" required />
      <Field {...f} name="owner_mobile" label="Owner mobile" type="tel" required hint="Lead alerts are texted here." />
      <Field {...f} name="owner_email" label="Owner email" type="email" required />
    </fieldset>
    <fieldset>
      <legend>Hours</legend>
      <label for="timezone">Timezone</label>
      <select id="timezone" name="timezone">
        {TIMEZONES.map((tz) => <option value={tz} selected={tz === f.form.timezone}>{tz}</option>)}
      </select>
      {f.errors.timezone && <p class="error">{f.errors.timezone}</p>}
      <p class="hint">Leave both times blank on days they are closed.</p>
      {DAYS.map((day) => (
        <div class="row">
          <span>{day[0].toUpperCase() + day.slice(1)}</span>
          <input type="time" name={`${day}_open`} value={f.form[`${day}_open`]} aria-label={`${day} opens`} />
          <input type="time" name={`${day}_close`} value={f.form[`${day}_close`]} aria-label={`${day} closes`} />
        </div>
      ))}
      {f.errors.hours && <p class="error">{f.errors.hours}</p>}
    </fieldset>
    <fieldset>
      <legend>What the assistant knows</legend>
      <Field {...f} name="services" label="Services" rows={3} hint="For example: AC repair, furnace repair, tune-ups." />
      <Field {...f} name="service_area" label="Service area" rows={3} hint="ZIP codes and cities." />
      <Field {...f} name="emergency_policy" label="Emergency policy" rows={3} />
      <Field {...f} name="ai_notes" label="Extra notes for the assistant" rows={4} />
    </fieldset>
    <fieldset>
      <legend>Jobs and lists</legend>
      <Field {...f} name="avg_job_value" label="Average job value (US dollars)" type="number" required hint="Used for the revenue estimate in the weekly report." />
      <Field {...f} name="job_length_minutes" label="Job length (minutes)" type="number" required />
      <Field {...f} name="ignore_numbers" label="Numbers to ignore" rows={4} hint="Staff and suppliers, one per line. These callers never get a text." />
    </fieldset>
    <button>Save client</button>
  </form>
)

export const NewClientPage = (f: FormProps) => (
  <Layout title="Add client" admin>
    <ClientForm {...f} />
  </Layout>
)

export const ClientPage = ({ client, notice, origin, ...f }: FormProps & { client: Client; notice?: Child; origin?: string }) => (
  <Layout title={client.business_name} admin>
    {notice && <p class="error" role="alert">{notice}</p>}
    <p>
      <a href={`/admin/clients/${client.id}/conversations`}>Conversations</a> ·{' '}
      <a href={`/admin/simulate?client=${client.id}`}>Simulate a missed call</a>
    </p>
    <form method="post" action={`/admin/clients/${client.id}/${client.active ? 'pause' : 'resume'}`}>
      <p>
        Status: <strong>{client.active ? 'Active' : 'Paused'}</strong>{' '}
        <button>{client.active ? 'Pause' : 'Resume'}</button>
      </p>
    </form>
    <form method="post" action={`/admin/clients/${client.id}/checklist`}>
      <fieldset>
        <legend>Setup checklist</legend>
        {setupSteps(client).map((step) => (
          <label class="check">
            <input type="checkbox" name="done" value={step.key} checked={step.done} disabled={step.key === 'number'} /> {step.label}
            {step.key === 'number' && ' (ticks itself once the number is saved below)'}
          </label>
        ))}
        {origin && (
          <p class="hint">
            Webhooks for this Twilio number, both HTTP POST. A call comes in: <code>{origin}/twilio/voice</code>. A message
            comes in: <code>{origin}/twilio/sms</code>
          </p>
        )}
        <p><button>Save checklist</button></p>
      </fieldset>
    </form>
    <ClientForm {...f} />
    <details style="margin-top: 2rem">
      <summary>Delete this client</summary>
      <p>This can't be undone. Clients with calls or conversations can't be deleted; pause them instead.</p>
      <form method="post" action={`/admin/clients/${client.id}/delete`}>
        <button>Delete {client.business_name}</button>
      </form>
    </details>
  </Layout>
)

const when = (seconds: number, client: Client) =>
  new Date(seconds * 1000).toLocaleString('en-US', { timeZone: client.timezone, dateStyle: 'medium', timeStyle: 'short' })

export const ConversationsPage = ({ client, conversations }: { client: Client; conversations: Conversation[] }) => (
  <Layout title={`${client.business_name}: conversations`} admin>
    <p><a href={`/admin/clients/${client.id}`}>Back to client</a></p>
    {conversations.length === 0 ? (
      <p>No conversations yet.</p>
    ) : (
      <div class="table">
        <table>
          <thead>
            <tr><th>Customer</th><th>Status</th><th>Started</th></tr>
          </thead>
          <tbody>
            {conversations.map((conv) => (
              <tr>
                <td><a href={`/admin/conversations/${conv.id}`}>{conv.customer_number}</a></td>
                <td>{conv.status.replace('_', ' ')}</td>
                <td>{when(conv.created_at, client)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </Layout>
)

const Transcript = ({ messages, client }: { messages: Message[]; client: Client }) => (
  <>
    {messages.length === 0 && <p>No messages.</p>}
    {messages.map((m) => (
      <>
        <blockquote class={m.direction}>{m.body}</blockquote>
        <p class="hint">{m.direction === 'in' ? 'Customer' : client.business_name}, {when(m.created_at, client)}</p>
      </>
    ))}
  </>
)

type ConversationProps = { client: Client; conversation: Conversation; messages: Message[]; draft?: string; error?: string }

export const ConversationPage = ({ client, conversation, messages, draft, error }: ConversationProps) => (
  <Layout title={conversation.customer_number} admin>
    <p>
      <a href={`/admin/clients/${client.id}/conversations`}>{client.business_name}</a> · Status:{' '}
      {conversation.status.replace('_', ' ')}
    </p>
    <Transcript messages={messages} client={client} />
    <form method="post">
      <label for="body">Send a text as {client.business_name}</label>
      <textarea id="body" name="body" rows={3} maxlength={1600} required>{draft}</textarea>
      {error && <p class="error" role="alert">{error}</p>}
      <p><button>Send text</button></p>
    </form>
  </Layout>
)

type SimulateProps = {
  clients: Client[]
  client: Client | null
  line: string
  number: string
  messages: Message[]
  heard?: string
}

export const SimulatePage = ({ clients, client, line, number, messages, heard }: SimulateProps) => {
  const who = client && (
    <>
      <input type="hidden" name="client" value={client.id} />
      <input type="hidden" name="line" value={line} />
    </>
  )
  return (
    <Layout title="Simulator" admin>
      <p>Runs the real flow with a made-up caller. Nothing is sent to anyone.</p>
      <form method="get">
        <label for="client">Client</label>
        <select id="client" name="client" required>
          {clients.map((cl) => <option value={cl.id} selected={cl.id === client?.id}>{cl.business_name}</option>)}
        </select>
        <label for="line">Caller: +1 212 555 0…</label>
        <input id="line" name="line" type="number" min="100" max="199" value={line} aria-describedby="line-note" />
        <p class="hint" id="line-note">Pick another number from 100 to 199 to play a new customer.</p>
        <p><button>Open</button></p>
      </form>
      {client && (
        <>
          <h2>{client.business_name}, call from {number}</h2>
          {!client.active && <p class="error">This client is paused, so callers won't get a text.</p>}
          <form method="post" action="/admin/simulate/call">{who}<button>Fake a missed call</button></form>
          {heard && <p role="status">Caller hears: “{heard}”</p>}
          <Transcript messages={messages} client={client} />
          <form method="post" action="/admin/simulate/text">
            {who}
            <label for="body">Reply as the customer</label>
            <textarea id="body" name="body" rows={2} required />
            <p><button>Send reply</button></p>
          </form>
        </>
      )}
    </Layout>
  )
}

export const PrivacyPage = ({ email }: { email: string }) => (
  <Layout title="Privacy policy">
    <p>Effective December 24, 2026</p>
    <p>
      Jenisys runs a missed-call texting service for heating and air conditioning companies. When you call one of these
      companies and nobody can answer, we text you back on that company's behalf so you can get help. This policy covers
      the information handled by that texting service.
    </p>
    <h2>What we collect</h2>
    <ul>
      <li>Your phone number and the time of your call.</li>
      <li>The text messages you send and receive.</li>
      <li>Details you choose to share, such as your name, service address, the problem, and times that suit you.</li>
    </ul>
    <h2>How we use it</h2>
    <p>
      We use this information only to respond to your enquiry: to reply to you, arrange your service visit, and pass your
      request to the company you called. Replies may be written by an automated assistant.
    </p>
    <h2>Who receives it</h2>
    <ul>
      <li>The company you called.</li>
      <li>
        The service providers that run the texting service: Twilio (calls and texts), Cloudflare (hosting and storage),
        Google and Groq (automated replies and calendar), and Resend (email alerts to the company). They handle the
        information under their own terms.
      </li>
      <li>Authorities, where the law requires it.</li>
    </ul>
    <p>
      We do not sell your information. We do not share your phone number, your messages, or your consent to receive texts
      with third parties or affiliates for marketing or promotional purposes.
    </p>
    <h2>How long we keep it</h2>
    <p>
      We keep call and message records for as long as we provide the service to the company you called, and delete them
      within 90 days after that ends. You can ask us to delete yours sooner. If you opt out, we keep your number on an
      opt-out list so that we don't text you again.
    </p>
    <h2>Your choices</h2>
    <p>
      Message frequency varies; expect a few messages per enquiry. Message and data rates may apply. Reply STOP to any
      message to stop receiving texts, or HELP for help. To see, correct, or delete your information, email{' '}
      <a href={`mailto:${email}`}>{email}</a>.
    </p>
    <p>See also our <a href="/sms-terms">SMS terms</a>.</p>
  </Layout>
)

export const SmsTermsPage = ({ email }: { email: string }) => (
  <Layout title="SMS terms">
    <p>Effective December 24, 2026</p>
    <p>
      These terms cover text messages sent by Jenisys on behalf of the heating and air conditioning company you called.
    </p>
    <h2>What the messages are for</h2>
    <p>
      The messages respond to your call: they ask what you need, collect the details for a service visit, and confirm
      appointments. They are not marketing messages.
    </p>
    <h2>How you consent</h2>
    <p>
      You contact the company first by calling its business number. If nobody can answer, a recorded message tells you that
      we are texting you, and we send a text to the number you called from. Consent to receive texts is not a condition of
      buying anything.
    </p>
    <h2>How often</h2>
    <p>Message frequency varies. Expect a few messages per enquiry.</p>
    <h2>Cost</h2>
    <p>Msg &amp; data rates may apply.</p>
    <h2>Stopping and getting help</h2>
    <p>
      Reply STOP to opt out, HELP for help. After you reply STOP you won't get any more texts from that company through
      this service unless you reply START. You can also email <a href={`mailto:${email}`}>{email}</a>.
    </p>
    <p>Mobile carriers are not liable for delayed or undelivered messages.</p>
    <p>See also our <a href="/privacy">privacy policy</a>.</p>
  </Layout>
)

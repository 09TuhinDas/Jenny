import { type Client, formatPhone } from './clients'
import { type Conversation, fullAddress } from './conversations'
import { Layout } from './layout'
import { formatWhen, local } from './time'
import { type ThreadItem, Thread } from './views'

export const NotFoundPage = () => (
  <Layout title="Page not found">
    <p>Check the address, or go back and try the link again.</p>
  </Layout>
)

export const ErrorPage = () => (
  <Layout title="Something went wrong">
    <p>The page could not be loaded. Nothing you typed was sent. Go back and try again in a minute.</p>
  </Layout>
)

export const MessagePage = ({ title, children }: { title: string; children: string }) => (
  <Layout title={title}>
    <p>{children}</p>
  </Layout>
)

type ConfirmProps = {
  client: Client
  conversation: Conversation
  thread: ThreadItem[]
  bookedAt: number | null
  now: number
  typed?: string
  notice?: { text: string; bad?: boolean }
}

/** The owner opens this from an alert, usually on a phone, without logging in. */
export const ConfirmPage = ({ client, conversation, thread, bookedAt, now, typed, notice }: ConfirmProps) => {
  const today = local(now, client.timezone)
  const booked = bookedAt && local(bookedAt, client.timezone)
  return (
    <Layout title="Confirm a visit" heading={conversation.name ?? 'New customer'}>
      {notice && <p class={`notice ${notice.bad ? 'bad' : 'good'}`} role="status">{notice.text}</p>}
      <dl>
        <dt>Phone</dt>
        <dd><a href={`tel:${conversation.customer_number}`}>{formatPhone(conversation.customer_number)}</a></dd>
        <dt>Problem</dt>
        <dd>{conversation.issue ?? 'Not given'}</dd>
        <dt>Address</dt>
        <dd>{fullAddress(conversation) || 'Not given'}</dd>
        <dt>Urgency</dt>
        <dd>{conversation.urgency ?? 'Not given'}</dd>
        <dt>Asked for</dt>
        <dd>{conversation.preferred_window ?? 'No time given'}</dd>
        {bookedAt && (
          <>
            <dt>Booked for</dt>
            <dd><strong>{formatWhen(bookedAt, client.timezone)}</strong></dd>
          </>
        )}
      </dl>
      <form method="post">
        <label for="when">{bookedAt ? 'Move the visit to' : 'Visit date and time'}</label>
        <input
          id="when"
          name="when"
          type="datetime-local"
          required
          min={`${today.date}T${today.time}`}
          value={typed ?? (booked ? `${booked.date}T${booked.time}` : '')}
          aria-describedby="when-note"
        />
        <p class="hint" id="when-note">
          Your local time. We'll text the customer from {client.business_name} as soon as you confirm.
        </p>
        <div class="actions"><button class="main">{bookedAt ? 'Move visit and text customer' : 'Confirm and text customer'}</button></div>
      </form>
      <h2>Conversation</h2>
      <Thread items={thread} client={client} />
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
        Groq (automated replies), Resend (email alerts to the company), and Google Calendar if the company uses it for
        bookings. They handle the information under their own terms.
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
      The messages respond to your call: they ask what you need, collect the details for a service visit, confirm
      appointments, and send up to two reminders if you stop replying. They are not marketing messages.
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

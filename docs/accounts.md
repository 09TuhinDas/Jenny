# Accounts, keys and DNS records

Set each secret with `npx wrangler secret put NAME` and paste the value when asked. For local work put it in
`.dev.vars`. Start with Twilio: its reviews take the longest.

| Secret | Needed for | Where it comes from |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Everything | You choose it |
| `SESSION_SECRET` | Everything | Random key |
| `GROQ_API_KEY` | The assistant | Groq console |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | Texts and calls | Twilio console home page |
| `RESEND_API_KEY` | Alert emails, weekly reports | Resend |
| `ADMIN_EMAIL` | Your copy of reports | Your own address |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Calendar booking (optional) | Google Cloud console |
| `TOKEN_ENC_KEY` | Calendar booking (optional) | Random key |

Random key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`

## 1. Cloudflare

1. Sign up at https://dash.cloudflare.com/sign-up and stay on the Workers Free plan.
2. Follow "Deploy" in the README. The site gets an address like `jenisys-textback.<your-subdomain>.workers.dev`.
3. Optional: to use an address like `text.jenisys.in`, the DNS for jenisys.in must be on Cloudflare. Then open the
   Worker, Settings, Domains & Routes, Add, Custom domain. Cloudflare creates the DNS record.

## 2. Twilio (start now)

1. Sign up at https://www.twilio.com/try-twilio and upgrade from trial. Trial accounts only text verified numbers.
2. Copy the Account SID and Auth Token from the console home page.
3. In Messaging, Regulatory Compliance, Onboarding, create the Primary Customer Profile with Jenisys's own details.
   Twilio says this can take 72 hours or more.
4. For each client, in this order:
   1. Create a Secondary Customer Profile with the client's details, not yours.
   2. Register a Brand under it (Low-Volume Standard suits a small HVAC company).
   3. Buy a local number, create a Messaging Service, and add the number to it.
   4. Register a Campaign and link it to that Messaging Service. Reviews take up to 5 business days.

Collect from each client: exact legal name (as on the IRS CP 575 letter), EIN, business type, address, website, and
an authorised representative's name, title, email and phone. The email should be on a business domain.

Each client pays its own Brand and Campaign fees. Check the current amounts at
https://help.twilio.com/articles/1260803965530.

Keep every number in one main Twilio account. The app will check signatures with a single auth token.

### The campaign form

- Use case: Customer Care, or Low Volume Mixed.
- How people opt in: "The customer calls the business's phone number. If nobody answers, a recorded message says a
  text is being sent, and one text is sent to the number they called from. They can reply STOP at any time."
- Privacy policy and terms: `/privacy` and `/sms-terms` on this app.
- Sample messages: copy the first text and a reminder from the simulator.

In Billing, set a usage trigger that emails you if daily spend passes an amount you choose.

## 3. Groq

1. Create a key at https://console.groq.com/keys.
2. In Data Controls, turn on Zero Data Retention.
3. Check your limits at https://console.groq.com/settings/limits. Free accounts appeared to get about 100 requests a day
   for each of the two models used here (December 2026). A conversation takes about 3 to 6. Beyond the limit, the backup
   script asks the questions instead.

## 4. Resend

1. Sign up at https://resend.com. The free plan allows 100 emails a day and 3,000 a month.
2. In Domains, add `notify.jenisys.in`.
3. Resend shows the DNS records. Copy them exactly into wherever the DNS for jenisys.in is managed. Expect about this:

   | Type | Name (under jenisys.in) | Purpose |
   | --- | --- | --- |
   | TXT | `resend._domainkey.notify` | DKIM |
   | MX | `send.notify` | Bounces |
   | TXT | `send.notify` | SPF |
   | TXT | `_dmarc.notify`, value `v=DMARC1; p=none;` | DMARC (recommended) |

4. Press Verify, then create an API key with sending access only, limited to that domain.

## 5. Google Calendar (optional)

1. At https://console.cloud.google.com create a project and enable the Google Calendar API.
2. Set up the OAuth consent screen as External, then publish it to Production. In Testing, client connections expire
   after 7 days.
3. Create an OAuth client of type Web application. Set the authorised redirect address to your `APP_URL` followed by
   `/google/callback`.
4. Until Google verifies the app, owners see an "unverified app" warning and at most 100 people can connect. Request
   verification once several clients use it.

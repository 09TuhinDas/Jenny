# Jenisys missed-call text-back

When an HVAC company misses a call, this app texts the caller, finds out what they need, and gets the visit to the
owner to confirm. You run it for clients; they never log in.

One Cloudflare Worker, one D1 database. [Accounts and keys](docs/accounts.md). [Design notes](docs/plan.md).

## Run locally

Needs Node 22.19 or newer.

```bash
npm ci
cp .dev.vars.example .dev.vars
npm run db:local
npm run dev
```

Open http://localhost:8787/admin. Put your Groq key in `.dev.vars` as `GROQ_API_KEY=...`. Everything can be tried in
**Simulator** without any other account. **Setup** shows which keys are present.

```bash
npm test
npm run typecheck
```

## Deploy

First time:

1. `npx wrangler login`
2. `npx wrangler d1 create jenisys-textback --location enam`. If it offers to edit the config for you, say no.
3. Fill in `wrangler.jsonc`: `database_id` (just printed), `CONTACT_EMAIL` (public), and `APP_URL`. If you don't know
   your address yet, find your workers.dev subdomain in the Cloudflare dashboard under Workers & Pages. The address is
   `https://jenisys-textback.<subdomain>.workers.dev`.
4. Set the two secrets the app can't run without. Say yes if asked to create the Worker.
   - `npx wrangler secret put ADMIN_PASSWORD` (20+ random characters from a password manager)
   - `npx wrangler secret put SESSION_SECRET` (a random key)
5. Set the rest as you get them: `npx wrangler secret put NAME`. See the table in [accounts.md](docs/accounts.md).

Every time, in this order:

```bash
npm run db:remote
npm run deploy
```

Random key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`

Changing `SESSION_SECRET` logs you out and breaks links already sent to owners. Changing `TOKEN_ENC_KEY` disconnects
every Google Calendar.

## Settings in wrangler.jsonc

| Name | Meaning |
| --- | --- |
| `APP_URL` | Public address of the app, no slash at the end. Locally it comes from `.dev.vars`. |
| `CONTACT_EMAIL` | Shown on the public pages, and where replies to alert emails go. |
| `SIMULATE` | `"true"`: texts and alerts are saved, not sent. `"false"`: live. |

## Onboard a client

1. **Collect** their legal name, EIN, address, website, an authorised contact, hours, services, service area, emergency
   policy, average job value, and staff numbers to ignore.
2. **Register them with Twilio** (brand, number, messaging service, campaign). See [accounts.md](docs/accounts.md). Do
   this first, because it takes days.
3. **Add the client** in the admin, with the Twilio number.
4. **Set the webhooks** on the Twilio number. The client's page shows both addresses.
   - Under Voice, "A call comes in": Webhook, the `/twilio/voice` address, HTTP POST. Same address for "Primary handler
     fails".
   - Under Messaging, "A message comes in": Webhook, the `/twilio/sms` address, HTTP POST. Same for "Primary handler
     fails". Retries are safe.
   - If the number is in a Messaging Service, open the service's Integration page and choose "Defer to sender's
     webhook".
5. **Try the conversation** in the simulator with their details, and adjust the notes.
6. **Set up forwarding** on their business line for busy and unanswered calls, to the Twilio number.
   - Ask their phone provider for "conditional call forwarding". VoIP systems have it in their settings.
   - Many mobile carriers use `**004*1XXXXXXXXXX#` to turn it on and `##004#` to turn it off. Verizon uses `*71` and the
     number, and `*73`. Codes vary, so check with the provider.
   - Forwarding must start before their voicemail does. These callers will no longer reach that voicemail.
7. **Test for real.** Call the business from a mobile that isn't in the ignore list and don't answer. Check that the
   text arrives, reply to it, and check that the owner gets the alert and that the confirm link works.
   - If the text never comes, look at the number shown in the conversation. Some providers forward calls with the
     business's own number instead of the caller's. Ask them to pass on the original caller ID.
8. **Tick the checklist.**
9. Optional: **Google Calendar.** Set booking to calendar, then send the owner the connect link from their page.

## When something goes wrong

The Clients page lists problems from the last 7 days. For details, run `npx wrangler tail` or open the Worker's logs in
the Cloudflare dashboard.

| You see | Meaning |
| --- | --- |
| Twilio error 30034 | The number isn't on an approved 10DLC campaign yet |
| Twilio error 30006 | Landline. The owner has been told to call |
| Twilio error 21610 | The person texted STOP to this number |
| The backup script answered | Groq was down, over its limit, or its answers were rejected |
| Every webhook gets 403 | `TWILIO_AUTH_TOKEN` is wrong, or the number is in a different Twilio account |

## When a client leaves

Turn off their forwarding, release the Twilio number, pause them, then use "Delete client" on their page within 90 days.
The privacy policy promises this. To delete one customer on request, open their conversation.

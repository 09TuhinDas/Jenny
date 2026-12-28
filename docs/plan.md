# Plan

One Worker, one D1 database, no build step beyond Wrangler. Stop for approval after each phase.

1. **Done:** scaffold, migrations, admin login, clients, `/privacy`, `/sms-terms`.
2. **Done:** missed call to first text: voice and SMS webhooks, signature check, dedupe, opt-out, `sendSms()`, simulator.
3. AI conversation: Gemini, then Groq, then script. JSON validation, emergencies, field collection.
4. Owner alerts, confirm link and page.
5. Follow-up cron with quiet hours, weekly report, "send test report now".
6. Google Calendar booking.
7. README with client onboarding, whole-flow simulator test, list of anything skipped.

## Files

- `src/index.tsx` routes
- `src/auth.ts` login, session cookie, attempt limit
- `src/clients.ts` client form validation and queries
- `src/twilio.ts` signature check and `sendSms()`
- `src/conversations.ts` missed calls, incoming texts, STOP/START/HELP
- `src/views.tsx` pages
- `migrations/` every table in the spec, plus `login_attempts` and `clients.checklist`

## Decisions

- `@cloudflare/vitest-plugin` is used because Cloudflare renamed `@cloudflare/vitest-pool-workers` to it in August 2026.
- The booking mode setting stays off the client form until Phase 6. Every client is `request` until then.
- The first text ends with "Reply STOP to opt out."
- The caller only hears "We're texting you right now" if a text was actually accepted.
- HELP gets our reply unless Twilio says it already answered (`OptOutType`).
- Clients with calls or conversations can't be deleted, only paused.

## Open questions

### Free Gemini and customer data (decide before Phase 3)

Google's terms (effective March 23, 2026, https://aistudio.google.com/docs/terms) say that on the free tier it uses
inputs to improve its products, that human reviewers may read them, and "Do not submit sensitive, confidential, or
personal information to the Unpaid Services." Our conversations contain names and home addresses.

Groq says it does not retain inference data by default (https://console.groq.com/docs/your-data).

Recommended: Groq first, then the script. Use Gemini only if billing is enabled on its project.

### Data retention

`/privacy` promises deletion within 90 days of a client leaving, and on request. Nothing automates that yet.

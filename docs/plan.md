# Design notes

## Files

- `src/index.tsx` public routes, Twilio webhooks, the owner's confirm page, Google sign-in
- `src/admin.tsx` everything behind the login, including the simulator
- `src/conversations.ts` missed calls, incoming texts, STOP/START/HELP, delivery failures
- `src/reply.ts` decides what to answer: emergency, forward, book, ask or hand off
- `src/ai.ts` prompt, Groq calls, checks on what the model says, backup script
- `src/alerts.ts` owner alerts (saved first, then sent, retried by cron)
- `src/google.ts` calendar slots and events
- `src/cron.ts` every 5 minutes: missed replies, reminders, unsent alerts, weekly reports
- `src/twilio.ts` signature check and `sendSms()`, the only place a text leaves the app
- `src/email.tsx`, `src/time.ts`, `src/tokens.ts`, `src/layout.tsx`, `src/views.tsx`, `src/public.tsx`

## Decisions

- **No Gemini.** Its free tier lets people at Google read inputs and says not to submit personal information. Two Groq
  models are tried, then the script.
- **Emergencies don't depend on the AI.** Gas, carbon monoxide, sparks, smoke and burning smells are matched in code and
  answered with fixed text.
- **The model can't promise anything.** Replies with links, prices, guarantees or "you're booked" are thrown away. Only
  the app confirms visits.
- **Replies wait 4 seconds**, so several quick texts get one answer.
- **Reminders:** 15 minutes after our last text, then 10am the next day, at most two per conversation, between 8am and
  9pm. Callers who never reply get them too. The first text and replies go out at any hour, because the customer has
  just called or written.
- **After a hand-off** the assistant stops. Later texts from the customer are forwarded to the owner, up to 10.
- **Callers we can't text** (landlines, refused numbers) become a "please call" alert.
- **Simulator callers** use 555-01XX numbers, reserved for fiction. Nothing is sent to them, and they are left out of
  live reports and calendars.
- **Weekly reports** start once a client has had a real missed call.

## Left out on purpose

- Voicemail for callers with a hidden number. They hear "please try us again later".
- Client logins, billing, multiple admin users, and languages other than English.
- Automatic deletion 90 days after a client leaves. It is a button, so nothing is lost by accident.
- Paging past 200 conversations per client.

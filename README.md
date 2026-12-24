# Jenisys missed-call text-back

Cloudflare Worker that texts back people whose call to an HVAC company went unanswered.
Status: Phase 1 of 7 (admin, clients, public pages). It does not send texts yet. See [docs/plan.md](docs/plan.md).

## Run locally

Needs Node 22.19 or newer.

```bash
npm ci
cp .dev.vars.example .dev.vars   # then edit the two values
npm run db:local
npm run dev
```

Open http://localhost:8787/admin in Chrome or Firefox. Safari refuses the Secure session cookie on plain http.
Changing `database_id` in `wrangler.jsonc` starts a new local database, so run `npm run db:local` again afterwards.

```bash
npm test
npm run typecheck
```

## Deploy

First time only:

1. `npx wrangler login`
2. `npx wrangler d1 create jenisys-textback --location enam`. If it offers to edit the config for you, say no.
3. In `wrangler.jsonc`, replace both `CHANGE-ME` values: the `database_id` it printed, and a public `CONTACT_EMAIL`.
4. `npx wrangler secret put ADMIN_PASSWORD` (20+ random characters from a password manager)
5. `npx wrangler secret put SESSION_SECRET` (paste a random key, see below). Say yes if asked to create the Worker.

Every time: `npm run db:remote`, then `npm run deploy`.

Random key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`

Changing `SESSION_SECRET` logs out every session. Changing `ADMIN_PASSWORD` alone does not.

Accounts, keys and DNS records: [docs/accounts.md](docs/accounts.md).

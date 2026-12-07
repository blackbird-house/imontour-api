# imontour-api

REST backend for the Imontour iOS/macOS trip-planning app. It is a **document store**: it saves, versions and returns trip documents per user. All trip rules (colors, timing, validation of itineraries) are applied by the client; the server only checks the document shape.

TypeScript, Hono, Postgres. Runs locally as a Node server and in deployed environments as a Vercel function backed by Supabase.

- Design: [docs/superpowers/specs/2026-10-20-imontour-api-design.md](docs/superpowers/specs/2026-10-20-imontour-api-design.md)
- Plan: [docs/superpowers/plans/2026-10-20-imontour-api.md](docs/superpowers/plans/2026-10-20-imontour-api.md)
- Backlog: [docs/backlog.md](docs/backlog.md), what is left after the first deployed version
- iOS account requirements: [docs/ios-account-answers.md](docs/ios-account-answers.md), our answers to the app's request (what is done, what the owner must check)
- Legal: [docs/legal](docs/legal/README.md), data inventory, privacy policy, terms, App Store privacy labels. Served at `/privacy` and `/terms` once finished (`npm run legal`)

## Quick start (local)

Prerequisites: Node 22.9+ (`.nvmrc` pins 22; 22.9 is needed for `--env-file-if-exists`) and Docker (for the local Postgres).

```sh
npm ci
npm run db:up                     # starts Postgres on 127.0.0.1:54329 (waits until healthy)
cp env/local.env.example .env
npm run dev                       # runs migrations automatically (local only), serves :3000
```

Shortcut: `npm run local` runs `npm run db:up` and then `npm run dev`. The local server logs every request to the console (local only; deployed environments rely on Vercel's logs).

`docker-compose.yml` is for **local development only**: the database is bound to loopback and uses a fixed dev password. Never reuse it anywhere else.

If the `imontour_test` database is missing (the volume was created before `docker/init-db.sql` existed), recreate the volume with `docker compose down -v` and `npm run db:up`. This deletes local data. `npm run db:down` stops the database and keeps the data.

In another terminal, get a local token and call the API:

```sh
TOKEN=$(npm run -s token)
BASE=http://localhost:3000

# Public remote config
curl -s $BASE/v1/config

# Public health check (queries the database)
curl -s -i $BASE/v1/health

# Create a trip with just a name (no destinations)
curl -s -i -X POST $BASE/v1/trips \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Japan 2027"}'
#   HTTP/1.1 201 Created, ETag: "1", Location: /v1/trips/<id>
#   {"schemaVersion":1,"id":"<id>","name":"Japan 2027","revision":1,"updatedAt":"2026-10-20T09:00:00.000Z","destinations":[]}

# Create a full trip with two destinations
curl -s -X POST $BASE/v1/trips \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{
    "schemaVersion": 1,
    "name": "Japan and Korea",
    "destinations": [
      {
        "id": "7d0a1f3e-2b6c-4a58-9e41-5c8d2f6b7a10",
        "rawInput": "Tokyo",
        "color": "coral",
        "place": {"displayName":"Tokyo","type":"city","latitude":35.68,"longitude":139.69,"countryCode":"JP"},
        "timing": {"mode":"explicitDates","startDay":"2027-04-01","endDay":"2027-04-06","isPlaceholder":false}
      },
      {
        "id": "b3c9e5a2-6d14-4f7b-8a20-1e9f4c3d5b62",
        "rawInput": "Seoul",
        "color": "teal",
        "place": {"displayName":"Seoul","type":"city","latitude":37.57,"longitude":126.98,"countryCode":"KR"},
        "timing": {"mode":"durationOnly","durationDays":4,"isPlaceholder":true}
      }
    ]
  }'

# List summaries (newest first)
curl -s "$BASE/v1/trips?limit=20" -H "Authorization: Bearer $TOKEN"

# Get one trip; note the ETag header (the revision) and the id
ID=<id from a previous response>
curl -s -i $BASE/v1/trips/$ID -H "Authorization: Bearer $TOKEN"
#   ETag: "1"

# Replace the whole trip. If-Match is required (428 without it, 412 if stale)
curl -s -X PUT $BASE/v1/trips/$ID \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -H 'If-Match: "1"' \
  -d '{"schemaVersion":1,"name":"Japan v2","destinations":[]}'

# Rename (unconditional: no If-Match)
curl -s -X PATCH $BASE/v1/trips/$ID \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Renamed"}'

# Delete (204)
curl -s -i -X DELETE $BASE/v1/trips/$ID -H "Authorization: Bearer $TOKEN"

# Your profile (the user is created by the first authenticated request)
curl -s $BASE/v1/me -H "Authorization: Bearer $TOKEN"
curl -s -X PATCH $BASE/v1/me \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"displayName":"Ana","locale":"en-GB"}'
```

`npm run token [uuid]` signs a token whose subject is the given UUID (default `00000000-0000-4000-8000-000000000001`). It only works with `APP_ENV=local`. The matching user is created by the first request that uses the token; the same subject always resolves to the same user.

## Environments

`APP_ENV` selects the environment: `local`, `dev`, `staging` or `prod`. Template files for each live in [`env/`](env/) (`local.env.example`, `dev.env.example`, `staging.env.example`, `prod.env.example`).

**Real values live in Vercel and Supabase environment settings, never in git.** `.env` and `.env.*` are git-ignored; only the `env/*.example` templates are committed.

### Supabase layout

Only **two Supabase projects** exist: staging and prod.

| Environment | Database | Schema | Hosted on |
|---|---|---|---|
| local | Docker Postgres (`docker-compose.yml`) | `public` | your machine |
| dev | staging Supabase project | `dev` (`DB_SCHEMA=dev`) | Vercel Preview |
| staging | staging Supabase project | `public` | Vercel, `staging` branch |
| prod | prod Supabase project | `public` | Vercel, `main` branch |

Dev shares the staging project's database but is isolated in its own schema. Migrations create the schema if it is missing.

### Variables

| Variable | Required | Environments | Meaning | Default |
|---|---|---|---|---|
| `APP_ENV` | yes | all | `local`, `dev`, `staging` or `prod` | none |
| `PORT` | no | local server only (ignored on Vercel) | HTTP port | `3000` |
| `DATABASE_URL` | yes | all | Postgres connection string. Deployed: the Supabase pooled (transaction) string, port 6543. Secret | none |
| `DB_SCHEMA` | no | all | Schema holding the app tables (`dev` on the dev environment) | `public` |
| `AUTH_ISSUER` | yes | all | Expected token `iss` (Supabase: `https://<ref>.supabase.co/auth/v1`) | none |
| `AUTH_AUDIENCE` | no | all | Expected token `aud` | `authenticated` |
| `AUTH_JWKS_URL` | exactly one of this and `AUTH_JWT_SECRET` | dev, staging, prod | Public signing keys URL used to verify tokens | none |
| `AUTH_JWT_SECRET` | exactly one of this and `AUTH_JWKS_URL` | dev, staging, prod | Legacy HS256 shared secret. Secret | none |
| `AUTH_LOCAL_KEY_FILE` | local only | local | Local ES256 key pair file, created on first start | `.local/jwks.json` in the template |
| `AUTH_ADMIN_URL` | no, with `AUTH_ADMIN_SERVICE_KEY` | dev, staging, prod | Supabase project URL, used to delete the auth user on `DELETE /v1/me`. Without it the provider account is left in place | none |
| `AUTH_ADMIN_SERVICE_KEY` | no, with `AUTH_ADMIN_URL` | dev, staging, prod | Supabase secret key for the call above: a new `sb_secret_...` API key (sent as `apikey` only) or the legacy `service_role` JWT (also sent as bearer). Secret, full admin rights | none |
| `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `APPLE_CLIENT_ID` | no, all four or none | dev, staging, prod | Let `DELETE /v1/me` revoke the user's Sign in with Apple token (see [Account deletion and Apple](#account-deletion-and-sign-in-with-apple)). Team id, key id and contents of the `.p8` key (newlines may be written `\n`), and the app's bundle id. The key is a secret. Without them the revoke is skipped | none |
| `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY`, `APNS_TOPICS` | no, all four or none | dev, staging, prod | Let the API send push notifications over APNs (see [Push notifications](#push-notifications-devices)). Team id, key id and contents of the `.p8` key with the Apple Push Notifications service enabled (newlines may be written `\n`), and a comma-separated list of the bundle ids the API sends for (each is an `apns-topic`; a device may only register with one of them). The key is a secret. Without them devices still register, and the test-push route answers 503 | none |
| `ADMIN_API_KEY` | no | dev, staging, prod | Turns on the operator-only `POST /v1/admin/export` (see [Data export](#data-export-operator-only)). At least 32 characters. Secret. Unset: the route does not exist (404) | none |
| `CONFIG_FILE` | no | all | Remote config document served at `GET /v1/config` | `config/remote-config.json` |

Safety guards, enforced at startup (a violation throws a `ConfigError` naming the variable):

- `APP_ENV=dev`, `staging` and `prod` refuse a `DATABASE_URL` that points at a local host: `localhost` (also `localhost.` and `*.localhost`), any `127.0.0.0/8` address, `::1` in any spelling, `::`, IPv4-mapped loopback (`::ffff:127.0.0.1`), `0.0.0.0`, `host.docker.internal`, or an empty host (a Unix socket, `postgres:///db?host=/var/run/postgresql`). `APP_ENV=local` is unrestricted.
- The Vercel entrypoint (`api/index.ts`) refuses `APP_ENV=local`.
- `AUTH_LOCAL_KEY_FILE` is only allowed when `APP_ENV=local`, so self-signed local tokens can never be accepted elsewhere.
- `AUTH_JWKS_URL` and `AUTH_JWT_SECRET` are mutually exclusive, and one of them is required outside local.
- `AUTH_ADMIN_URL` and `AUTH_ADMIN_SERVICE_KEY` must be set together or not at all.
- `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY` and `APNS_TOPICS` must be set together or not at all.
- Empty strings count as unset.

## Auth

The iOS app signs in with Apple through Supabase Auth and sends the resulting Supabase JWT as `Authorization: Bearer <jwt>`. The API verifies the token locally (no call to Supabase) using `AUTH_JWKS_URL` or the HS256 `AUTH_JWT_SECRET`, and enforces `iss`, `aud` and `exp`.

Supabase **anonymous-user tokens** (`is_anonymous: true`) are rejected with 401 on every authenticated route: trips belong to real accounts, so the app must sign in (e.g. Sign in with Apple) before calling the API.

If the signing keys cannot be fetched (JWKS timeout, network error, non-200 or invalid JWKS response), authenticated routes answer **503** `service_unavailable` instead of 401, so a Supabase outage does not sign users out. Clients should retry a 503 and only treat a 401 as "signed out". A token whose key id is not in the JWKS is still 401.

Locally there is no Supabase: `npm run token` signs a token with the local key file that the local server trusts.

### Sign in providers (Supabase config as code)

The Apple and Google sign-in settings live in [`supabase/config.toml`](supabase/config.toml) and are pushed to the hosted Supabase projects with the Supabase CLI (a dev dependency). `config push` only touches properties declared in that file, so the rest of each project is left alone. The API needs no change: it only reads `iss`, `sub` and `email` from the token.

Staging and prod are separate Supabase projects, so push once per project:

```bash
cp supabase/.env.example supabase/.env   # git-ignored; fill in the values for the target project
npx supabase login                       # once
npx supabase link --project-ref <ref>    # or pass --project-ref below
npm run supabase:diff -- --project-ref <ref>   # preview
npm run supabase:push -- --project-ref <ref>   # asks to confirm each change
```

Values for `supabase/.env` (secrets stay out of git):

| Variable | Meaning |
|---|---|
| `SUPABASE_AUTH_EXTERNAL_APPLE_CLIENT_ID` | iOS bundle ID(s), comma-separated (native Sign in with Apple) |
| `SUPABASE_AUTH_EXTERNAL_APPLE_SECRET` | Empty for native iOS only. A generated JWT (expires every 6 months) if a web client is added |
| `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` | Google Web client ID, then the iOS client ID, comma-separated |
| `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET` | Secret of the Google Web client |

One-time setup outside the repo: enable Sign in with Apple on the app's identifier in the Apple Developer account, and create the Web and iOS OAuth clients in Google Cloud (the Web client's authorized redirect URI is `https://<ref>.supabase.co/auth/v1/callback`). The iOS app then signs in with the native SDKs and calls `signInWithIdToken`. The nonce check stays on (`skip_nonce_check = false`), so the app must generate a nonce, give Google its SHA-256 hash and pass the raw value to `signInWithIdToken`; skipping the check would allow a stolen Google ID token to be replayed.

Not verified against a real project yet: run `supabase:diff` first and check the output.

`GET /v1/config` and `GET /v1/health` are public; everything under `/v1/trips` and `/v1/me` requires a token.

### Data export (operator only)

For access/portability requests that arrive by email. Not part of `openapi.yaml` or the app (the Bruno collection has it in its own **Admin** folder): only you call it, with a secret that is not a user token. It exists only when `ADMIN_API_KEY` is set on that environment.

```sh
curl -s -X POST https://<api>/v1/admin/export \
  -H "Authorization: Bearer $ADMIN_API_KEY" -H 'Content-Type: application/json' \
  -d '{"email":"person@example.com"}' -o export.json
```

- Returns `{ exportedAt, users: [{ user, identities, trips, devices }] }`: the profile, sign-in identities, the full trip documents and the push devices (install id, bundle id, APNs token and environment, platform, app version, locale, time zone, last active time and notification choices). The email match is case-insensitive; several accounts with the same email are all returned. 404 if there is none.
- **Verify the requester first**: reply only to the address the account is registered with (or have them confirm from inside the app), and send the file through a secure channel.
- The address travels in the body, not the URL, and the audit log line (`admin export: users <ids>`) never contains it. Wrong or missing key: 401.
- Rotate the key by changing the env var and redeploying. Remove it to switch the route off.

### Account deletion and Sign in with Apple

Apple requires an app that offers Sign in with Apple to **revoke the user's token** when they delete their account. Supabase does not do that, and a native sign-in gives us no refresh token, so the app sends a fresh authorization code on deletion:

1. The app asks Apple for a new authorization (`ASAuthorizationAppleIDProvider`, `authorizationCode`) right before calling delete. A code is single-use and lasts about 5 minutes.
2. It calls `DELETE /v1/me` with the header `X-Apple-Authorization-Code: <code>`. Apps that signed in another way omit the header.
3. After deleting the data, the API signs a short-lived client secret (ES256, from `APPLE_*`), exchanges the code at `https://appleid.apple.com/auth/token` and revokes the resulting refresh token at `/auth/revoke`.

Revoking is best effort, like the Supabase cleanup: a failure is logged (`apple token revoke failed (request <id>)`) and the answer is still 204, because the data is already gone. **Not verified against Apple yet**: the first real check is to sign in with a TestFlight build, delete the account with the header, then confirm the app disappears from Settings > Apple Account > Sign in with Apple. The `APPLE_CLIENT_ID` must be the bundle id the code was issued for. Create the key in Apple Developer > Keys with Sign in with Apple enabled; it does not expire (unlike a web client secret).

### Users and identities

Our user id does not depend on the identity provider. A token only proves "issuer X says subject Y"; the API maps that pair to its own `users.id` and uses only that id (trips reference `users.id`, never the provider subject).

```
Bearer token -> verifier -> { issuer, subject, email? }
             -> user resolver (find-or-create in `identities`) -> users.id
             -> routes (trips, /v1/me)
```

- **Provisioning is automatic.** The first authenticated request for an unknown `(issuer, subject)` creates the user (and copies the token's `email`, if any). It is safe under concurrent first requests: one user is created, the others pick it up (a transaction-scoped advisory lock keyed by the identity, with the `identities` primary key as backstop).
- Only `iss`, `sub` and optionally `email` are read from the token, never provider-specific claims, so Apple, email/magic link and Google sign-in through Supabase need no code. The subject is opaque (1-255 characters).
- Accounts are **never linked by email** (an unverified email would allow account takeover). Linking a second identity to a user is a future, explicit action.
- Tables: `users (id, display_name, email, locale, created_at, updated_at)` and `identities (issuer, subject, user_id, created_at)` with primary key `(issuer, subject)`; `trips.user_id` references `users.id` with `on delete cascade`.
- Migration `002_users.sql` backfills one user per distinct existing `trips.user_id` (the old Supabase user id becomes `users.id`) and links it to the configured `AUTH_ISSUER`, so existing sessions keep working and no trip data moves. It needs `AUTH_ISSUER` at migration time, which `npm run migrate` and the local server pass automatically. Run it with the same issuer the tokens carry.

### Profile endpoints

- `GET /v1/me`: the profile (`id`, `displayName`, `email`, `locale`, `createdAt`, `updatedAt`).
- `PATCH /v1/me`: change `displayName` (max 100 characters) and/or `locale` (a BCP 47 tag such as `en-GB`). Absent fields are unchanged, `null` clears, at least one field is required (422 otherwise). `id` and `email` cannot be changed.
- `DELETE /v1/me`: hard-deletes the user (and, with `X-Apple-Authorization-Code`, revokes the Sign in with Apple token); their trips and identities cascade (204). Required by Apple for apps with Sign in with Apple. Afterwards the identity provider is asked to delete the sign-in account through the `IdentityProviderAdmin` port (Supabase adapter when `AUTH_ADMIN_URL` and `AUTH_ADMIN_SERVICE_KEY` are set, no-op otherwise, including locally). Provider cleanup is best effort: a failure is logged and the request still answers 204. The Supabase adapter has not been exercised against a real project yet.

A token that is still valid after deletion (it lives until `exp`) provisions a fresh, empty account on the next request, so `GET` and `PATCH /v1/me` do not answer 404 for it; 404 only appears in a race with a concurrent delete. Repeating `DELETE /v1/me` with such a token is 204 again (idempotent, never 404). Clients should drop the session after a successful delete.

### Push notifications (devices)

The API sends push notifications to the iOS app over APNs directly (no Firebase; see the iOS repo's ADR-0025 and `docs/api/push-requirements.md`). Stage 1 is built: the device records, the endpoints and the sender. The reminder scheduler and the announcement tool come later (design: `docs/superpowers/specs/2026-11-26-push-devices-design.md`).

- `PUT /v1/me/devices/{installId}`: register or update this install's device (APNs token and environment, platform, app version, locale, time zone, `lastActiveAt` and a flat `preferences` object). Idempotent. If the id belongs to another user the record moves to the caller. A user keeps at most 20 devices (the least recently active are dropped). `422` names the field that is out of range; a non-UUID `installId` is `404`.
- `DELETE /v1/me/devices/{installId}`: always `204`, also when the record is missing or someone else's (which is not revealed and not touched).
- `POST /v1/me/devices/{installId}/test`: sends a literal "Test notification" to the caller's own device, to check delivery on a real phone. `404` in production (`APP_ENV=prod`) and for a device that is missing or not the caller's; `409` when APNs rejected the token (the record is removed); `502` when APNs did not deliver; `503` when the server has no APNs credentials.
- Account deletion removes the user's devices (foreign key cascade on `devices.user_id`).

**Apple Developer setup (once per team).** Create a key under Keys with the *Apple Push Notifications service (APNs)* capability, download the `.p8` once, and note its key id and the team id. One key serves all three environments. Each App ID (`com.blackbird.imontour.dev`, `.staging` and the production id) needs the Push Notifications capability. Set `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY` and `APNS_TOPICS` (for example `com.blackbird.imontour.dev,com.blackbird.imontour.staging`) on the deployment.

**The topic is per device.** The app sends its `bundleId` in the `PUT`, and the record keeps it as its `apns-topic`, so builds with different bundle ids can share one deployment (today dev and staging share one Vercel environment) and a Staging token is never sent with the Production topic. When `APNS_TOPICS` is set, a `bundleId` outside the list is a `422` naming the field, which catches a typo before it stores a token that can never receive. Without `APNS_TOPICS` any well-formed bundle id is stored (push is off anyway).

The sender is `src/push/apns.ts` (ES256 provider token with `jose`, signed at most once per 50 minutes, HTTP/2 through `node:http2`). A `410`, `BadDeviceToken` or `DeviceTokenNotForTopic` answer means the token is dead; anything else is a retryable failure. Tests use a fake transport and a fake sender, so no test talks to Apple.

### Swapping auth providers later

The API is configured for **one issuer** today. Multi-issuer support (`AUTH_ISSUERS` as a list, each with its own JWKS) is deliberately not built yet; this is the documented swap path:

1. Add the new issuer and its JWKS to config (this is the part that needs multi-issuer support: the verifier would pick the key set by the token's `iss`).
2. Run a one-off script that inserts `identities` rows (new issuer, new subject, existing `user_id`). No trip data moves.
3. Remove the old issuer from config.

## Deploying

### Supabase (once per project: staging and prod)

1. Create the project (staging, then prod).
2. Enable the Apple provider under Authentication > Providers.
3. Copy the pooled (transaction pooler) connection string, port 6543, for `DATABASE_URL`.
4. Leave the **Data API** schemas as they are and never add `dev` to its exposed schemas. The API talks to Postgres directly and never uses the Data API; migration `003_enable_rls.sql` turns on row level security (no policies) and drops the `anon`/`authenticated` grants, so the anon key shipped in the app cannot read or write any table through `/rest/v1`. The API connects as the table owner (`postgres`), which bypasses RLS; if it ever connects as another role, that role needs `BYPASSRLS` or explicit policies.
5. Note the issuer (`https://<project-ref>.supabase.co/auth/v1`) for `AUTH_ISSUER` and the JWKS URL (`<issuer>/.well-known/jwks.json`) for `AUTH_JWKS_URL`. Projects still on the legacy shared secret can use `AUTH_JWT_SECRET` instead.

### Vercel

1. Create one Vercel project from this repo. `vercel.json` rewrites `/v1/(.*)` to the `api/index.ts` function and bundles `config/**`.
2. Set environment variables per target, using the templates in `env/`:
   - Preview deployments: the **dev** set (staging project, `DB_SCHEMA=dev`, `APP_ENV=dev`), with a branch-scoped override for branch `staging` (the **staging** set) that must take precedence over the generic Preview (dev) variables.
   - Production (`main`): the **prod** set.
3. `public/` is committed empty on purpose: with the "Other" framework preset Vercel serves `public/` as static output, and without it may serve the repository root. Do not delete it.

### Migrations

Migrations are **not** run on request or at function start, and **nothing in CI or Vercel runs them**. Apply them yourself against the target environment **before the new code goes live** (before promoting or merging a change that needs them):

```sh
DATABASE_URL=... DB_SCHEMA=... APP_ENV=... AUTH_ISSUER=... AUTH_JWKS_URL=... npm run migrate
```

`npm run migrate` loads the same config as the server (so all required variables must be present, including the auth ones) and prints the migrations it applied. Locally, `npm run dev` runs them for you.

`002_users.sql` is not compatible with the previous code (the old code writes trips for users that have no `users` row, which the new foreign key rejects), so deploy right after migrating. It also needs `AUTH_ISSUER` to match the `iss` of the tokens already in use, because that is the issuer it links existing users to.

### Updating the config document

Edit `config/remote-config.json` (or the file `CONFIG_FILE` points at) and ship it with a deploy. If you change a file on a long-running host, replace it atomically (write a temp file, then rename it over the original) because the file is read per request and a partial write would be served.

### First-deploy checklist

The Vercel wiring (rewrite, function entrypoint, bundled files) is covered by local tests but **has not been verified against a real Vercel deploy yet**. On the first deploy, check:

0. Run `npm run migrate` against this environment before the first request (see [Migrations](#migrations)).
1. `curl https://<preview>/v1/config` returns 200 JSON. If every route returns 404, the `/v1/(.*)` to `/api` rewrite is handing the function the `/api` path instead of the original; adjust `vercel.json` / `api/index.ts`.
2. An authenticated `GET /v1/trips` returns `{"items":[],"nextCursor":null}`, and `GET /v1/me` returns the profile (creating the user on first call).
3. `config/remote-config.json` is bundled (`includeFiles` in `vercel.json`). If `/v1/config` returns 500, check how `CONFIG_FILE` resolves in the function.
4. A missing or invalid environment variable shows up as a cold-start failure or 500 in the Vercel function logs, with a `ConfigError` message naming the variable.
5. Source files are not served: `curl -i https://<preview>/package.json` and `curl -i https://<preview>/src/app.ts` must both return 404, not the file.
6. The Data API is locked: `curl -s -i https://<project-ref>.supabase.co/rest/v1/trips -H "apikey: <anon-key>" -H "Authorization: Bearer <anon-key>"` must **not** return trip rows (expect 401/403/404 or `[]` with no data, never rows). Run it against `trips`, `users` and `identities` on staging and prod after migrating.

## Before release: upgrade Vercel and Supabase to Pro

**Upgrade both Vercel and Supabase to the Pro plan before release.** Vercel Hobby is for non-commercial use only. Supabase free projects pause when idle, which would make the API unavailable.

## Database browser (local only)

`npm run db:browse -- <local|dev|staging|prod>` starts [Adminer](https://www.adminer.org/) in Docker and opens it pre-filled for that environment. It is bound to `127.0.0.1:8080`, lives behind the `tools` compose profile, and is never deployed. Stop it with `npm run db:browse:stop`.

- `local` needs nothing. For `dev`, `staging` and `prod`, create a git-ignored `.env.<name>` from `env/<name>.env.example`; the script reads `DATABASE_URL` and `DB_SCHEMA` (dev uses the `dev` schema). `BROWSE_DATABASE_URL` overrides `DATABASE_URL` for browsing only.
- **Prod requires `BROWSE_DATABASE_URL` for a read-only Postgres role** (the script refuses to use the API's own credentials). Create the role once in the prod Supabase project, granting `usage` on the schema and `select` on its tables.
- The password is not put in the URL: type it into the Adminer login form.
- Prefer the Supabase session pooler (port 5432) over the transaction pooler (6543).

## Testing

```sh
npm test            # vitest (everything)
npm run test:api    # only the black-box HTTP suite in test/api
npm run test:coverage  # vitest with v8 coverage of src/ (text table + HTML report in coverage/)
npm run lint        # eslint
npm run build       # tsc --noEmit (type-check only)
npm run format      # prettier --write . (config in .prettierrc.json; docs and README are ignored)
npm run format:check # prettier --check . (what CI runs; fails if any file is unformatted)
```

By default `npm test` runs against an **in-process PGlite database**, so no Docker is needed. Set `TEST_DATABASE_URL` to run against real Postgres instead; CI does:

```sh
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/imontour_test npm test
```

Each test file works in its own throwaway schema.

`npm run test:coverage` prints a per-file table for `src/**`. Not covered on purpose: the `src/server.ts` entry (signal wiring and `process.exit`; everything it calls is tested in `test/lifecycle.test.ts`) and the throw-if-called stubs in `src/openapi.ts`.

### Black-box API tests (`test/api`)

Most tests call `app.fetch` in-process. `test/api` talks to a base URL over **real HTTP** and checks the whole contract: config ETag/304, auth failures, the trip lifecycle with `ETag`/`If-Match`/`Location`, pagination, 412/413/415/422/428, per-user isolation, `/v1/me` and the error shape.

- **Default (`npm test`, CI):** the suite starts the real app with `@hono/node-server` on an ephemeral loopback port over the test database and local tokens, and stops it and drops the schema afterwards.
- **Remote:** to check an already running server (a local dev server, or a dev/staging deployment), set all of:

  ```sh
  API_BASE_URL=https://your-dev-or-staging-host \
  API_TEST_TOKEN=<valid access token of a dedicated test user> \
  API_TEST_ALLOW_REMOTE=1 \
  npm run test:api
  ```

  `API_TEST_ALLOW_REMOTE=1` is a required explicit opt-in, and the base URL must be `https` (plain `http` is accepted only for loopback hosts); otherwise the run throws before sending anything. Optional `API_TEST_TOKEN_OTHER` (a second test user) enables the "another user's trip" checks. The suite uses unique trip names and deletes every trip it creates. It skips `DELETE /v1/me` (it would delete the real test user) and the expired-token check (it cannot mint tokens).

  **Never run it against production.** It writes real data to whatever server it points at; use a dedicated test user on dev or staging only.

| Folder / file | Covers |
|---|---|
| `test/schemas` | Trip document validation (days, UUIDs, open strings, limits) |
| `test/domain` | Trip summary derivation (place names, start/end day) |
| `test/http` | ETag/If-Match parsing and cursor encoding |
| `test/repo` | Postgres trip and user repositories (CRUD, revisions, pagination, per-user isolation, delete cascade) |
| `test/routes` | HTTP routes: trips, `/v1/me`, config, body limit |
| `test/auth` | Token verification, user resolver (provisioning, concurrency), provider admin adapters, local key handling |
| `test/db` | Migrations, including the `002_users.sql` backfill and the `003_enable_rls.sql` RLS and grants |
| `test/env.test.ts`, `test/env.examples.test.ts` | Config loading, safety guards, `env/*.example` drift |
| `test/deps.test.ts`, `test/e2e.local.test.ts` | Dependency wiring and a full local lifecycle |
| `test/api` | Black-box contract suite over real HTTP (local ephemeral server, or an opt-in remote one) |
| `test/routes/health.test.ts` | Health check (200, 503, timeout) and `X-Request-Id` |
| `test/lifecycle.test.ts` | Server startup (local setup, request logging, deployed mode) and graceful shutdown |
| `test/routes/requestlog.test.ts` | Local request logging keeps the JSON 404/error handlers |
| `test/errors.test.ts` | Error mapping (Postgres invalid-input codes to 422, generic 500) |
| `test/openapi.test.ts` | OpenAPI document generation |

## OpenAPI

[`openapi.yaml`](openapi.yaml) is generated from the Zod schemas and route declarations. Regenerate it with `npm run openapi` and commit the result; CI runs `npm run openapi:check` and fails if it is out of date.

Operation ids: `listTrips`, `createTrip`, `getTrip`, `replaceTrip`, `renameTrip`, `deleteTrip`, `getMe`, `updateMe`, `deleteMe`, `getConfig`, `getHealth`.

Notes for client generation:

- `color`, `place.type` and `timing.mode` are **open strings, never enums**. Clients must accept unknown values and ignore unknown fields. The OpenAPI descriptions list the known values.
- Day fields (`startDay`, `endDay`) are `yyyy-MM-dd` strings with no time or zone.
- The iOS `tripID` is `id` in the API.
- Ids are RFC UUIDs. In request bodies, nil or hand-made UUIDs (wrong version/variant bits) are rejected with 422; a bad id in the path is simply a 404.
- The trip `id` is returned lowercase. Destination ids are returned exactly as sent (iOS `UUID().uuidString` is uppercase), so compare ids as `UUID` values, not strings.
- Timestamps (`updatedAt`) carry fractional seconds, e.g. `2026-10-20T16:22:19.857Z`. Swift decoders need `.withFractionalSeconds`, e.g. `ISO8601DateTranscoder(options: [.withInternetDateTime, .withFractionalSeconds])` for swift-openapi-generator, or a custom `JSONDecoder.dateDecodingStrategy`.
- `schemaVersion` is an integer; only `1` exists. Treat a value above 1 as unsupported.
- `If-Match` is documented as required on PUT; a request without it gets 428.
- Authenticated operations can answer 503 when the auth key service is unreachable (see [Auth](#auth)).

## API client collection

[`bruno/`](bruno) is a [Bruno](https://www.usebruno.com) **workspace** (`bruno/workspace.yml`) holding the API collection (`bruno/collections/imontour-api/`) and its environments. The collection is **generated** from `openapi.yaml` by `npm run collection`; CI runs `npm run collection:check` and fails if it is out of date, so it cannot drift from the API. Do not edit the `.yml` files by hand: change the example bodies in `src/collection.ts` (or the generator in `src/bruno.ts`) and regenerate. Adding an endpoint without an example there fails the build.

It is stored as OpenCollection YAML, which needs Bruno 3.0 or newer. In Bruno: open the workspace dropdown (top left), choose **Open workspace**, select the `bruno/` folder, then pick an environment in the collection.

| Environment | Database | Schema | Hosted on |
|---|---|---|---|
| local | Docker Postgres (`docker-compose.yml`) | `public` | your machine |
| dev | staging Supabase project | `dev` (`DB_SCHEMA=dev`) | Vercel Preview |
| staging | staging Supabase project | `public` | Vercel, `staging` branch |
| prod | prod Supabase project | `public` | Vercel, `main` branch |

Dev shares the staging project's database but is isolated in its own schema. Migrations create the schema if it is missing.

### Variables

| Variable | Required | Environments | Meaning | Default |
|---|---|---|---|---|
| `APP_ENV` | yes | all | `local`, `dev`, `staging` or `prod` | none |
| `PORT` | no | local server only (ignored on Vercel) | HTTP port | `3000` |
| `DATABASE_URL` | yes | all | Postgres connection string. Deployed: the Supabase pooled (transaction) string, port 6543. Secret | none |
| `DB_SCHEMA` | no | all | Schema holding the app tables (`dev` on the dev environment) | `public` |
| `AUTH_ISSUER` | yes | all | Expected token `iss` (Supabase: `https://<ref>.supabase.co/auth/v1`) | none |
| `AUTH_AUDIENCE` | no | all | Expected token `aud` | `authenticated` |
| `AUTH_JWKS_URL` | exactly one of this and `AUTH_JWT_SECRET` | dev, staging, prod | Public signing keys URL used to verify tokens | none |
| `AUTH_JWT_SECRET` | exactly one of this and `AUTH_JWKS_URL` | dev, staging, prod | Legacy HS256 shared secret. Secret | none |
| `AUTH_LOCAL_KEY_FILE` | local only | local | Local ES256 key pair file, created on first start | `.local/jwks.json` in the template |
| `AUTH_ADMIN_URL` | no, with `AUTH_ADMIN_SERVICE_KEY` | dev, staging, prod | Supabase project URL, used to delete the auth user on `DELETE /v1/me`. Without it the provider account is left in place | none |
| `AUTH_ADMIN_SERVICE_KEY` | no, with `AUTH_ADMIN_URL` | dev, staging, prod | Supabase secret key for the call above: a new `sb_secret_...` API key (sent as `apikey` only) or the legacy `service_role` JWT (also sent as bearer). Secret, full admin rights | none |
| `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `APPLE_CLIENT_ID` | no, all four or none | dev, staging, prod | Let `DELETE /v1/me` revoke the user's Sign in with Apple token (see [Account deletion and Apple](#account-deletion-and-sign-in-with-apple)). Team id, key id and contents of the `.p8` key (newlines may be written `\n`), and the app's bundle id. The key is a secret. Without them the revoke is skipped | none |
| `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY`, `APNS_TOPICS` | no, all four or none | dev, staging, prod | Let the API send push notifications over APNs (see [Push notifications](#push-notifications-devices)). Team id, key id and contents of the `.p8` key with the Apple Push Notifications service enabled (newlines may be written `\n`), and a comma-separated list of the bundle ids the API sends for (each is an `apns-topic`; a device may only register with one of them). The key is a secret. Without them devices still register, and the test-push route answers 503 | none |
| `ADMIN_API_KEY` | no | dev, staging, prod | Turns on the operator-only `POST /v1/admin/export` (see [Data export](#data-export-operator-only)). At least 32 characters. Secret. Unset: the route does not exist (404) | none |
| `CONFIG_FILE` | no | all | Remote config document served at `GET /v1/config` | `config/remote-config.json` |

Safety guards, enforced at startup (a violation throws a `ConfigError` naming the variable):

- `APP_ENV=dev`, `staging` and `prod` refuse a `DATABASE_URL` that points at a local host: `localhost` (also `localhost.` and `*.localhost`), any `127.0.0.0/8` address, `::1` in any spelling, `::`, IPv4-mapped loopback (`::ffff:127.0.0.1`), `0.0.0.0`, `host.docker.internal`, or an empty host (a Unix socket, `postgres:///db?host=/var/run/postgresql`). `APP_ENV=local` is unrestricted.
- The Vercel entrypoint (`api/index.ts`) refuses `APP_ENV=local`.
- `AUTH_LOCAL_KEY_FILE` is only allowed when `APP_ENV=local`, so self-signed local tokens can never be accepted elsewhere.
- `AUTH_JWKS_URL` and `AUTH_JWT_SECRET` are mutually exclusive, and one of them is required outside local.
- `AUTH_ADMIN_URL` and `AUTH_ADMIN_SERVICE_KEY` must be set together or not at all.
- `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY` and `APNS_TOPICS` must be set together or not at all.
- Empty strings count as unset.

## Auth

The iOS app signs in with Apple through Supabase Auth and sends the resulting Supabase JWT as `Authorization: Bearer <jwt>`. The API verifies the token locally (no call to Supabase) using `AUTH_JWKS_URL` or the HS256 `AUTH_JWT_SECRET`, and enforces `iss`, `aud` and `exp`.

Supabase **anonymous-user tokens** (`is_anonymous: true`) are rejected with 401 on every authenticated route: trips belong to real accounts, so the app must sign in (e.g. Sign in with Apple) before calling the API.

If the signing keys cannot be fetched (JWKS timeout, network error, non-200 or invalid JWKS response), authenticated routes answer **503** `service_unavailable` instead of 401, so a Supabase outage does not sign users out. Clients should retry a 503 and only treat a 401 as "signed out". A token whose key id is not in the JWKS is still 401.

Locally there is no Supabase: `npm run token` signs a token with the local key file that the local server trusts.

### Sign in providers (Supabase config as code)

The Apple and Google sign-in settings live in [`supabase/config.toml`](supabase/config.toml) and are pushed to the hosted Supabase projects with the Supabase CLI (a dev dependency). `config push` only touches properties declared in that file, so the rest of each project is left alone. The API needs no change: it only reads `iss`, `sub` and `email` from the token.

Staging and prod are separate Supabase projects, so push once per project:

```bash
cp supabase/.env.example supabase/.env   # git-ignored; fill in the values for the target project
npx supabase login                       # once
npx supabase link --project-ref <ref>    # or pass --project-ref below
npm run supabase:diff -- --project-ref <ref>   # preview
npm run supabase:push -- --project-ref <ref>   # asks to confirm each change
```

Values for `supabase/.env` (secrets stay out of git):

| Variable | Meaning |
|---|---|
| `SUPABASE_AUTH_EXTERNAL_APPLE_CLIENT_ID` | iOS bundle ID(s), comma-separated (native Sign in with Apple) |
| `SUPABASE_AUTH_EXTERNAL_APPLE_SECRET` | Empty for native iOS only. A generated JWT (expires every 6 months) if a web client is added |
| `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` | Google Web client ID, then the iOS client ID, comma-separated |
| `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET` | Secret of the Google Web client |

One-time setup outside the repo: enable Sign in with Apple on the app's identifier in the Apple Developer account, and create the Web and iOS OAuth clients in Google Cloud (the Web client's authorized redirect URI is `https://<ref>.supabase.co/auth/v1/callback`). The iOS app then signs in with the native SDKs and calls `signInWithIdToken`. The nonce check stays on (`skip_nonce_check = false`), so the app must generate a nonce, give Google its SHA-256 hash and pass the raw value to `signInWithIdToken`; skipping the check would allow a stolen Google ID token to be replayed.

Not verified against a real project yet: run `supabase:diff` first and check the output.

`GET /v1/config` and `GET /v1/health` are public; everything under `/v1/trips` and `/v1/me` requires a token.

### Data export (operator only)

For access/portability requests that arrive by email. Not part of `openapi.yaml` or the app (the Bruno collection has it in its own **Admin** folder): only you call it, with a secret that is not a user token. It exists only when `ADMIN_API_KEY` is set on that environment.

```sh
curl -s -X POST https://<api>/v1/admin/export \
  -H "Authorization: Bearer $ADMIN_API_KEY" -H 'Content-Type: application/json' \
  -d '{"email":"person@example.com"}' -o export.json
```

- Returns `{ exportedAt, users: [{ user, identities, trips, devices }] }`: the profile, sign-in identities, the full trip documents and the push devices (install id, bundle id, APNs token and environment, platform, app version, locale, time zone, last active time and notification choices). The email match is case-insensitive; several accounts with the same email are all returned. 404 if there is none.
- **Verify the requester first**: reply only to the address the account is registered with (or have them confirm from inside the app), and send the file through a secure channel.
- The address travels in the body, not the URL, and the audit log line (`admin export: users <ids>`) never contains it. Wrong or missing key: 401.
- Rotate the key by changing the env var and redeploying. Remove it to switch the route off.

### Account deletion and Sign in with Apple

Apple requires an app that offers Sign in with Apple to **revoke the user's token** when they delete their account. Supabase does not do that, and a native sign-in gives us no refresh token, so the app sends a fresh authorization code on deletion:

1. The app asks Apple for a new authorization (`ASAuthorizationAppleIDProvider`, `authorizationCode`) right before calling delete. A code is single-use and lasts about 5 minutes.
2. It calls `DELETE /v1/me` with the header `X-Apple-Authorization-Code: <code>`. Apps that signed in another way omit the header.
3. After deleting the data, the API signs a short-lived client secret (ES256, from `APPLE_*`), exchanges the code at `https://appleid.apple.com/auth/token` and revokes the resulting refresh token at `/auth/revoke`.

Revoking is best effort, like the Supabase cleanup: a failure is logged (`apple token revoke failed (request <id>)`) and the answer is still 204, because the data is already gone. **Not verified against Apple yet**: the first real check is to sign in with a TestFlight build, delete the account with the header, then confirm the app disappears from Settings > Apple Account > Sign in with Apple. The `APPLE_CLIENT_ID` must be the bundle id the code was issued for. Create the key in Apple Developer > Keys with Sign in with Apple enabled; it does not expire (unlike a web client secret).

### Users and identities

Our user id does not depend on the identity provider. A token only proves "issuer X says subject Y"; the API maps that pair to its own `users.id` and uses only that id (trips reference `users.id`, never the provider subject).

```
Bearer token -> verifier -> { issuer, subject, email? }
             -> user resolver (find-or-create in `identities`) -> users.id
             -> routes (trips, /v1/me)
```

- **Provisioning is automatic.** The first authenticated request for an unknown `(issuer, subject)` creates the user (and copies the token's `email`, if any). It is safe under concurrent first requests: one user is created, the others pick it up (a transaction-scoped advisory lock keyed by the identity, with the `identities` primary key as backstop).
- Only `iss`, `sub` and optionally `email` are read from the token, never provider-specific claims, so Apple, email/magic link and Google sign-in through Supabase need no code. The subject is opaque (1-255 characters).
- Accounts are **never linked by email** (an unverified email would allow account takeover). Linking a second identity to a user is a future, explicit action.
- Tables: `users (id, display_name, email, locale, created_at, updated_at)` and `identities (issuer, subject, user_id, created_at)` with primary key `(issuer, subject)`; `trips.user_id` references `users.id` with `on delete cascade`.
- Migration `002_users.sql` backfills one user per distinct existing `trips.user_id` (the old Supabase user id becomes `users.id`) and links it to the configured `AUTH_ISSUER`, so existing sessions keep working and no trip data moves. It needs `AUTH_ISSUER` at migration time, which `npm run migrate` and the local server pass automatically. Run it with the same issuer the tokens carry.

### Profile endpoints

- `GET /v1/me`: the profile (`id`, `displayName`, `email`, `locale`, `createdAt`, `updatedAt`).
- `PATCH /v1/me`: change `displayName` (max 100 characters) and/or `locale` (a BCP 47 tag such as `en-GB`). Absent fields are unchanged, `null` clears, at least one field is required (422 otherwise). `id` and `email` cannot be changed.
- `DELETE /v1/me`: hard-deletes the user (and, with `X-Apple-Authorization-Code`, revokes the Sign in with Apple token); their trips and identities cascade (204). Required by Apple for apps with Sign in with Apple. Afterwards the identity provider is asked to delete the sign-in account through the `IdentityProviderAdmin` port (Supabase adapter when `AUTH_ADMIN_URL` and `AUTH_ADMIN_SERVICE_KEY` are set, no-op otherwise, including locally). Provider cleanup is best effort: a failure is logged and the request still answers 204. The Supabase adapter has not been exercised against a real project yet.

A token that is still valid after deletion (it lives until `exp`) provisions a fresh, empty account on the next request, so `GET` and `PATCH /v1/me` do not answer 404 for it; 404 only appears in a race with a concurrent delete. Repeating `DELETE /v1/me` with such a token is 204 again (idempotent, never 404). Clients should drop the session after a successful delete.

### Push notifications (devices)

The API sends push notifications to the iOS app over APNs directly (no Firebase; see the iOS repo's ADR-0025 and `docs/api/push-requirements.md`). Stage 1 is built: the device records, the endpoints and the sender. The reminder scheduler and the announcement tool come later (design: `docs/superpowers/specs/2026-11-26-push-devices-design.md`).

- `PUT /v1/me/devices/{installId}`: register or update this install's device (APNs token and environment, platform, app version, locale, time zone, `lastActiveAt` and a flat `preferences` object). Idempotent. If the id belongs to another user the record moves to the caller. A user keeps at most 20 devices (the least recently active are dropped). `422` names the field that is out of range; a non-UUID `installId` is `404`.
- `DELETE /v1/me/devices/{installId}`: always `204`, also when the record is missing or someone else's (which is not revealed and not touched).
- `POST /v1/me/devices/{installId}/test`: sends a literal "Test notification" to the caller's own device, to check delivery on a real phone. `404` in production (`APP_ENV=prod`) and for a device that is missing or not the caller's; `409` when APNs rejected the token (the record is removed); `502` when APNs did not deliver; `503` when the server has no APNs credentials.
- Account deletion removes the user's devices (foreign key cascade on `devices.user_id`).

**Apple Developer setup (once per team).** Create a key under Keys with the *Apple Push Notifications service (APNs)* capability, download the `.p8` once, and note its key id and the team id. One key serves all three environments. Each App ID (`com.blackbird.imontour.dev`, `.staging` and the production id) needs the Push Notifications capability. Set `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY` and `APNS_TOPICS` (for example `com.blackbird.imontour.dev,com.blackbird.imontour.staging`) on the deployment.

**The topic is per device.** The app sends its `bundleId` in the `PUT`, and the record keeps it as its `apns-topic`, so builds with different bundle ids can share one deployment (today dev and staging share one Vercel environment) and a Staging token is never sent with the Production topic. When `APNS_TOPICS` is set, a `bundleId` outside the list is a `422` naming the field, which catches a typo before it stores a token that can never receive. Without `APNS_TOPICS` any well-formed bundle id is stored (push is off anyway).

The sender is `src/push/apns.ts` (ES256 provider token with `jose`, signed at most once per 50 minutes, HTTP/2 through `node:http2`). A `410`, `BadDeviceToken` or `DeviceTokenNotForTopic` answer means the token is dead; anything else is a retryable failure. Tests use a fake transport and a fake sender, so no test talks to Apple.

### Swapping auth providers later

The API is configured for **one issuer** today. Multi-issuer support (`AUTH_ISSUERS` as a list, each with its own JWKS) is deliberately not built yet; this is the documented swap path:

1. Add the new issuer and its JWKS to config (this is the part that needs multi-issuer support: the verifier would pick the key set by the token's `iss`).
2. Run a one-off script that inserts `identities` rows (new issuer, new subject, existing `user_id`). No trip data moves.
3. Remove the old issuer from config.

## Deploying

### Supabase (once per project: staging and prod)

1. Create the project (staging, then prod).
2. Enable the Apple provider under Authentication > Providers.
3. Copy the pooled (transaction pooler) connection string, port 6543, for `DATABASE_URL`.
4. Leave the **Data API** schemas as they are and never add `dev` to its exposed schemas. The API talks to Postgres directly and never uses the Data API; migration `003_enable_rls.sql` turns on row level security (no policies) and drops the `anon`/`authenticated` grants, so the anon key shipped in the app cannot read or write any table through `/rest/v1`. The API connects as the table owner (`postgres`), which bypasses RLS; if it ever connects as another role, that role needs `BYPASSRLS` or explicit policies.
5. Note the issuer (`https://<project-ref>.supabase.co/auth/v1`) for `AUTH_ISSUER` and the JWKS URL (`<issuer>/.well-known/jwks.json`) for `AUTH_JWKS_URL`. Projects still on the legacy shared secret can use `AUTH_JWT_SECRET` instead.

### Vercel

1. Create one Vercel project from this repo. `vercel.json` rewrites `/v1/(.*)` to the `api/index.ts` function and bundles `config/**`.
2. Set environment variables per target, using the templates in `env/`:
   - Preview deployments: the **dev** set (staging project, `DB_SCHEMA=dev`, `APP_ENV=dev`), with a branch-scoped override for branch `staging` (the **staging** set) that must take precedence over the generic Preview (dev) variables.
   - Production (`main`): the **prod** set.
3. `public/` is committed empty on purpose: with the "Other" framework preset Vercel serves `public/` as static output, and without it may serve the repository root. Do not delete it.

### Migrations

Migrations are **not** run on request or at function start, and **nothing in CI or Vercel runs them**. Apply them yourself against the target environment **before the new code goes live** (before promoting or merging a change that needs them):

```sh
DATABASE_URL=... DB_SCHEMA=... APP_ENV=... AUTH_ISSUER=... AUTH_JWKS_URL=... npm run migrate
```

`npm run migrate` loads the same config as the server (so all required variables must be present, including the auth ones) and prints the migrations it applied. Locally, `npm run dev` runs them for you.

`002_users.sql` is not compatible with the previous code (the old code writes trips for users that have no `users` row, which the new foreign key rejects), so deploy right after migrating. It also needs `AUTH_ISSUER` to match the `iss` of the tokens already in use, because that is the issuer it links existing users to.

### Updating the config document

Edit `config/remote-config.json` (or the file `CONFIG_FILE` points at) and ship it with a deploy. If you change a file on a long-running host, replace it atomically (write a temp file, then rename it over the original) because the file is read per request and a partial write would be served.

### First-deploy checklist

The Vercel wiring (rewrite, function entrypoint, bundled files) is covered by local tests but **has not been verified against a real Vercel deploy yet**. On the first deploy, check:

0. Run `npm run migrate` against this environment before the first request (see [Migrations](#migrations)).
1. `curl https://<preview>/v1/config` returns 200 JSON. If every route returns 404, the `/v1/(.*)` to `/api` rewrite is handing the function the `/api` path instead of the original; adjust `vercel.json` / `api/index.ts`.
2. An authenticated `GET /v1/trips` returns `{"items":[],"nextCursor":null}`, and `GET /v1/me` returns the profile (creating the user on first call).
3. `config/remote-config.json` is bundled (`includeFiles` in `vercel.json`). If `/v1/config` returns 500, check how `CONFIG_FILE` resolves in the function.
4. A missing or invalid environment variable shows up as a cold-start failure or 500 in the Vercel function logs, with a `ConfigError` message naming the variable.
5. Source files are not served: `curl -i https://<preview>/package.json` and `curl -i https://<preview>/src/app.ts` must both return 404, not the file.
6. The Data API is locked: `curl -s -i https://<project-ref>.supabase.co/rest/v1/trips -H "apikey: <anon-key>" -H "Authorization: Bearer <anon-key>"` must **not** return trip rows (expect 401/403/404 or `[]` with no data, never rows). Run it against `trips`, `users` and `identities` on staging and prod after migrating.

## Before release: upgrade Vercel and Supabase to Pro

**Upgrade both Vercel and Supabase to the Pro plan before release.** Vercel Hobby is for non-commercial use only. Supabase free projects pause when idle, which would make the API unavailable.

## Database browser (local only)

`npm run db:browse -- <local|dev|staging|prod>` starts [Adminer](https://www.adminer.org/) in Docker and opens it pre-filled for that environment. It is bound to `127.0.0.1:8080`, lives behind the `tools` compose profile, and is never deployed. Stop it with `npm run db:browse:stop`.

- `local` needs nothing. For `dev`, `staging` and `prod`, create a git-ignored `.env.<name>` from `env/<name>.env.example`; the script reads `DATABASE_URL` and `DB_SCHEMA` (dev uses the `dev` schema). `BROWSE_DATABASE_URL` overrides `DATABASE_URL` for browsing only.
- **Prod requires `BROWSE_DATABASE_URL` for a read-only Postgres role** (the script refuses to use the API's own credentials). Create the role once in the prod Supabase project, granting `usage` on the schema and `select` on its tables.
- The password is not put in the URL: type it into the Adminer login form.
- Prefer the Supabase session pooler (port 5432) over the transaction pooler (6543).

## Testing

```sh
npm test            # vitest (everything)
npm run test:api    # only the black-box HTTP suite in test/api
npm run test:coverage  # vitest with v8 coverage of src/ (text table + HTML report in coverage/)
npm run lint        # eslint
npm run build       # tsc --noEmit (type-check only)
npm run format      # prettier --write . (config in .prettierrc.json; docs and README are ignored)
npm run format:check # prettier --check . (what CI runs; fails if any file is unformatted)
```

By default `npm test` runs against an **in-process PGlite database**, so no Docker is needed. Set `TEST_DATABASE_URL` to run against real Postgres instead; CI does:

```sh
TEST_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/imontour_test npm test
```

Each test file works in its own throwaway schema.

`npm run test:coverage` prints a per-file table for `src/**`. Not covered on purpose: the `src/server.ts` entry (signal wiring and `process.exit`; everything it calls is tested in `test/lifecycle.test.ts`) and the throw-if-called stubs in `src/openapi.ts`.

### Black-box API tests (`test/api`)

Most tests call `app.fetch` in-process. `test/api` talks to a base URL over **real HTTP** and checks the whole contract: config ETag/304, auth failures, the trip lifecycle with `ETag`/`If-Match`/`Location`, pagination, 412/413/415/422/428, per-user isolation, `/v1/me` and the error shape.

- **Default (`npm test`, CI):** the suite starts the real app with `@hono/node-server` on an ephemeral loopback port over the test database and local tokens, and stops it and drops the schema afterwards.
- **Remote:** to check an already running server (a local dev server, or a dev/staging deployment), set all of:

  ```sh
  API_BASE_URL=https://your-dev-or-staging-host \
  API_TEST_TOKEN=<valid access token of a dedicated test user> \
  API_TEST_ALLOW_REMOTE=1 \
  npm run test:api
  ```

  `API_TEST_ALLOW_REMOTE=1` is a required explicit opt-in, and the base URL must be `https` (plain `http` is accepted only for loopback hosts); otherwise the run throws before sending anything. Optional `API_TEST_TOKEN_OTHER` (a second test user) enables the "another user's trip" checks. The suite uses unique trip names and deletes every trip it creates. It skips `DELETE /v1/me` (it would delete the real test user) and the expired-token check (it cannot mint tokens).

  **Never run it against production.** It writes real data to whatever server it points at; use a dedicated test user on dev or staging only.

| Folder / file | Covers |
|---|---|
| `test/schemas` | Trip document validation (days, UUIDs, open strings, limits) |
| `test/domain` | Trip summary derivation (place names, start/end day) |
| `test/http` | ETag/If-Match parsing and cursor encoding |
| `test/repo` | Postgres trip and user repositories (CRUD, revisions, pagination, per-user isolation, delete cascade) |
| `test/routes` | HTTP routes: trips, `/v1/me`, config, body limit |
| `test/auth` | Token verification, user resolver (provisioning, concurrency), provider admin adapters, local key handling |
| `test/db` | Migrations, including the `002_users.sql` backfill and the `003_enable_rls.sql` RLS and grants |
| `test/env.test.ts`, `test/env.examples.test.ts` | Config loading, safety guards, `env/*.example` drift |
| `test/deps.test.ts`, `test/e2e.local.test.ts` | Dependency wiring and a full local lifecycle |
| `test/api` | Black-box contract suite over real HTTP (local ephemeral server, or an opt-in remote one) |
| `test/routes/health.test.ts` | Health check (200, 503, timeout) and `X-Request-Id` |
| `test/lifecycle.test.ts` | Server startup (local setup, request logging, deployed mode) and graceful shutdown |
| `test/routes/requestlog.test.ts` | Local request logging keeps the JSON 404/error handlers |
| `test/errors.test.ts` | Error mapping (Postgres invalid-input codes to 422, generic 500) |
| `test/openapi.test.ts` | OpenAPI document generation |

## OpenAPI

[`openapi.yaml`](openapi.yaml) is generated from the Zod schemas and route declarations. Regenerate it with `npm run openapi` and commit the result; CI runs `npm run openapi:check` and fails if it is out of date.

Operation ids: `listTrips`, `createTrip`, `getTrip`, `replaceTrip`, `renameTrip`, `deleteTrip`, `getMe`, `updateMe`, `deleteMe`, `getConfig`, `getHealth`.

Notes for client generation:

- `color`, `place.type` and `timing.mode` are **open strings, never enums**. Clients must accept unknown values and ignore unknown fields. The OpenAPI descriptions list the known values.
- Day fields (`startDay`, `endDay`) are `yyyy-MM-dd` strings with no time or zone.
- The iOS `tripID` is `id` in the API.
- Ids are RFC UUIDs. In request bodies, nil or hand-made UUIDs (wrong version/variant bits) are rejected with 422; a bad id in the path is simply a 404.
- The trip `id` is returned lowercase. Destination ids are returned exactly as sent (iOS `UUID().uuidString` is uppercase), so compare ids as `UUID` values, not strings.
- Timestamps (`updatedAt`) carry fractional seconds, e.g. `2026-10-20T16:22:19.857Z`. Swift decoders need `.withFractionalSeconds`, e.g. `ISO8601DateTranscoder(options: [.withInternetDateTime, .withFractionalSeconds])` for swift-openapi-generator, or a custom `JSONDecoder.dateDecodingStrategy`.
- `schemaVersion` is an integer; only `1` exists. Treat a value above 1 as unsupported.
- `If-Match` is documented as required on PUT; a request without it gets 428.
- Authenticated operations can answer 503 when the auth key service is unreachable (see [Auth](#auth)).

## API client collection

[`bruno/`](bruno) holds a ready-made request collection for [Bruno](https://www.usebruno.com) and its environments. It is **generated** from `openapi.yaml` by `npm run collection`; CI runs `npm run collection:check` and fails if it is out of date, so it cannot drift from the API. Do not edit the `.yml` files by hand: change the example bodies in `src/collection.ts` (or the generator in `src/bruno.ts`) and regenerate. Adding an endpoint without an example there fails the build.

It is stored as OpenCollection YAML (`opencollection.yml` plus one `.yml` per request), which needs Bruno 3.0 or newer. In Bruno: **Open Collection**, choose the `bruno/` folder, then pick an environment.

| Environment | `baseUrl`                           | Notes                                                              |
| ----------- | ----------------------------------- | ------------------------------------------------------------------ |
| `local`     | `http://localhost:3000`             | token: `npm run -s token`                                          |
| `dev`       | `https://imontour-api.vercel.app`   | the only deployed environment for now (single Vercel environment)  |
| `staging`   | `https://imontour-staging.invalid`  | placeholder: set the real URL in `src/bruno.ts` once it exists     |
| `prod`      | `https://imontour-prod.invalid`     | placeholder, same                                                  |

Variables: `baseUrl` (per environment), the secrets `token`, `adminApiKey` (the **Admin** folder's operator export) and `appleAuthCode` (optional, for **Delete the account**), and `tripId` / `etag`, which the trip requests set themselves (run **Create a trip** first). Secret values are entered in Bruno per environment and are never written to the repo.

Getting a `token`:

- **Local server:** `npm run -s token` prints one.
- **Deployed API:** sign in a Supabase test user (Authentication > Users, "Auto Confirm User" ticked) and use the `access_token` it returns. It lasts about an hour.

  ```sh
  curl -s "https://<project-ref>.supabase.co/auth/v1/token?grant_type=password" \
    -H "apikey: <anon or publishable key>" -H "Content-Type: application/json" \
    -d '{"email":"<test-user-email>","password":"<password>"}'
  ```

**Replace a trip** needs the current ETag in `If-Match` (send it back exactly as received, weak or strong); the trip requests fill `etag` for you. Renaming does not use `If-Match`.

The last request, **Delete the account**, deletes the signed-in user and all their data; use a test user.

## API behavior notes

- **Revisions:** every trip has an integer `revision`, returned as a quoted `ETag` (`"3"`) on GET, POST, PUT and PATCH. Behind a CDN that compresses responses (Vercel does) the ETag arrives **weak**, `W/"3"`. Send it back in `If-Match` exactly as received: the API accepts both forms. The trip body's `revision` field is the same number.
- **PUT** replaces the whole document and requires `If-Match`: missing is **428**, stale is **412** with `currentRevision` in the body. `id`, `revision` and `updatedAt` in the body are ignored.
- **PATCH** only renames, **unconditionally** (last write wins), and bumps the revision. `If-Match` is not part of the contract and is not in `openapi.yaml`: behind Vercel, a `PATCH` that carries `If-Match` can be answered with a platform 412 *after* the rename was applied. The server itself still honours a stale `If-Match` with 412 when called directly. For a change that must not overwrite a newer revision, use `PUT` with `If-Match`.
- **Not yours is not found:** another user's trip, or an id that is not a UUID, returns 404.
- **The profile has no revision**: `/v1/me` sends no `ETag` and ignores `If-Match` (last write wins).
- **Errors** share one shape: `{"error":{"code":"...","message":"..."}}`. A 412 adds a top-level `currentRevision`.
- **POST** takes one body schema: a trip whose `destinations` is optional (absent means `[]`, an empty trip). A client-supplied `id` and destination ids are kept; a duplicate id is 409.
- **Content type:** request bodies must be `application/json`, otherwise 415. A request with **no** `Content-Type` and no body validates as `{}`: POST creates an empty trip (201), PUT and PATCH answer 422.
- **Unknown fields** in request bodies are stripped, not stored.
- **Text:** strings containing a NUL character or an unpaired UTF-16 surrogate are rejected with 422 (Postgres cannot store them).
- **Limits:** 1 MB body (413) and at most 200 destinations (422).
- **List:** `limit` defaults to 20 (max 100); `nextCursor` is an opaque string, `null` on the last page; a bad cursor is 400. Pagination never returns a duplicate, but a trip edited between page requests (for example from another device) moves to the front and can be missing from that traversal until the list is reloaded from page 1.
- `GET /v1/health` is public and never cached (`Cache-Control: no-store`). It runs `select 1` against the database: `200 {"status":"ok"}`, or `503 {"status":"unavailable"}` if the database fails or does not answer within 3 s. The body carries no versions or error details; the reason goes to the function log. Point an uptime monitor at it (alert on anything but 200).
- **Request ids:** every response carries `X-Request-Id` (a client-supplied one is kept, otherwise a UUID is generated). The log line of an unexpected 500 starts with `request <id>:`, so a client report can be matched to a Vercel log entry.
- `GET /v1/config` is public, sends an `ETag` and `Cache-Control: no-cache`, and answers 304 to a matching `If-None-Match`.

## Project layout

```
api/index.ts          Vercel entrypoint (thin adapter)
src/
  server.ts           local Node server (runs migrations when APP_ENV=local)
  app.ts              builds the Hono app from dependencies
  deps.ts, env.ts     wiring and environment validation
  errors.ts, uuid.ts  API error type and handler, shared UUID pattern
  routes/, schemas/   HTTP routes and Zod schemas
  repo/, db/          Postgres repositories (trips, users) and client
  auth/, http/        token verification, user resolver, provider admin port + adapters, ETag and cursor helpers
  domain/             trip summary logic
db/migrations/        SQL migrations (applied in filename order)
scripts/              token, migrate, generate-openapi, db-browse
config/               remote-config.json
env/                  per-environment variable templates
docker/, docker-compose.yml   local Postgres (development only)
test/                 vitest suites
openapi.yaml          generated API description
bruno/                generated Bruno workspace with the API collection and environments (npm run collection)
```

## Git workflow

Three long-lived branches, promoted in one direction:

| Branch | Holds | Receives |
|---|---|---|
| `develop` | integrated work, always the base for new work | feature pull requests |
| `staging` | what is being prepared for release | pull requests from `develop` |
| `main` | released code only, every release is tagged `vX.Y.Z` | pull requests from `staging` |

1. **Start every piece of work from `develop`:** `git switch develop && git pull && git switch -c <type>/<short-name>`. Never branch from `main` or `staging`.
2. **Open the pull request into `develop`.** Do not merge without review.
3. **Promote:** open a pull request from `develop` into `staging` when you want to test the combined work there.
4. **Release:** when `staging` is ready, open a pull request from `staging` into `main`, merge it, then tag that `main` commit (`git tag vX.Y.Z && git push origin vX.Y.Z`) and publish the release.

Use merge commits (not squash) for the promotion pull requests (`develop` into `staging`, `staging` into `main`) so the long-lived branches never diverge. Nobody pushes directly to `develop`, `staging` or `main`.

CI (`.github/workflows/ci.yml`) runs lint, format check, type-check, tests against Postgres 16, and the OpenAPI check on every pull request and on pushes to `develop`, `staging` and `main`. Vercel deploys `main` to the one environment that exists today, so a merge into `main` goes live.

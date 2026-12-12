# imontour-api

REST backend for the Imontour iOS/macOS trip-planning app. It is a **document store**: it saves, versions and returns trip documents per user. All trip rules (colors, timing, validation of itineraries) are applied by the client; the server only checks the document shape.

TypeScript and DynamoDB, deployed to AWS Lambda behind API Gateway with CloudFormation/SAM ([`template.yaml`](template.yaml)). The move from Vercel and Postgres is in progress: see the [serverless migration plan](docs/superpowers/plans/2026-12-11-serverless-sam-migration.md). Phases 1 and 2 (removing Postgres and Vercel, the SAM template) are done. In Phase 3 the routes moved from Hono to a small Lambda HTTP kit (`src/adapters/http/`) with one entry point per function (`src/handlers/`); Phase 4 (local development on DynamoDB Local) is done; dev is deployed, and the CI and deploy workflows (Phase 6) are in place for it (see [CI and deploys](#ci-and-deploys)).

- Design: [docs/superpowers/specs/2026-10-20-imontour-api-design.md](docs/superpowers/specs/2026-10-20-imontour-api-design.md)
- Plan: [docs/superpowers/plans/2026-10-20-imontour-api.md](docs/superpowers/plans/2026-10-20-imontour-api.md)
- Backlog: [docs/backlog.md](docs/backlog.md), what is left after the first deployed version
- iOS account requirements: [docs/ios-account-answers.md](docs/ios-account-answers.md), our answers to the app's request (what is done, what the owner must check)
- Chat: [docs/chat/decisions.md](docs/chat/decisions.md), the decisions behind chat, and [docs/ios-chat-answers.md](docs/ios-chat-answers.md), our reply to the app's chat API proposal
- Profiles and follow: [docs/follow/decisions.md](docs/follow/decisions.md) and [docs/ios-follow-answers.md](docs/ios-follow-answers.md), the same for the app's follow request
- Legal: [docs/legal](docs/legal/README.md), data inventory, privacy policy, terms, App Store privacy labels. Served at `/privacy` and `/terms` once finished (`npm run legal`)

## Architecture

```
iOS app --Bearer JWT--> API Gateway HTTP API --> Lambda (trips, users, system, admin) --> DynamoDB (one table)
    |                     checks the token                  |
    +--Apple/Google--> Cognito user pool <-- account deletion +--> SSM Parameter Store (secrets), APNs
```

Everything is created from [`template.yaml`](template.yaml), one stack per environment in its own AWS project. The code is hexagonal (see [layering](docs/architecture/layering.md) and [Project layout](#project-layout)).

## Quick start (local)

Prerequisites: Node 22, the exact version in `.nvmrc` (`nvm use`), the npm version in `package.json` `packageManager`, and Docker (for DynamoDB Local).

```sh
npm ci
cp env/local.env.example .env     # then set AUTH_JWT_SECRET to any local value
npm run local                     # starts DynamoDB Local, creates the table, serves the API on http://localhost:3000
```

`npm run local` runs `npm run dynamo:up` (below), then `scripts/local-server.ts`: one Node process that serves every route in [`template.yaml`](template.yaml) with **the same Lambda handlers that are deployed** (`src/handlers/*.ts`), turning each HTTP request into the API Gateway event the handler would receive. It reads `.env`, refuses to start unless `APP_ENV=local` and `AWS_ENDPOINT_URL_DYNAMODB` is set to a local address (`localhost`, `127.0.0.1`, `host.docker.internal`), so it does not reach real AWS, and a route no function serves answers `404 {"message":"Not Found"}` like API Gateway. There is no gateway authorizer, so with `APP_ENV=local` the handlers verify the bearer token themselves (HS256, `AUTH_JWT_SECRET`). Code changes need a restart.

Why not `sam local start-api`? SAM only overrides environment variables the template already declares, so it cannot give the functions `AWS_ENDPOINT_URL_DYNAMODB` or `AUTH_JWT_SECRET` (found by trying it: the health check went to real AWS). Supporting it would mean declaring local-only variables in `template.yaml`, which is deployed, so that stays an owner decision.

### DynamoDB Local

| Command | What it does |
|---|---|
| `npm run dynamo:up` | `docker compose up -d --wait` (the `amazon/dynamodb-local` image on `127.0.0.1:8000`, in-memory, see [`docker-compose.yml`](docker-compose.yml)), then `dynamo:init` |
| `npm run dynamo:init` | creates the table `DYNAMODB_TABLE` (default `imontour-local`) if it is missing, with the keys and TTL attribute read from the `Table` resource in [`template.yaml`](template.yaml), so local and deployed tables cannot drift. Safe to repeat. Refuses any endpoint that is not local |
| `npm run dynamo:down` | `docker compose down`. The data is in memory, so this empties it |

The endpoint is `AWS_ENDPOINT_URL_DYNAMODB` (default `http://127.0.0.1:8000`). Other scripts: `npm run sam:build` (`sam build`; `npm run build` is the type-check), `npm run deploy:dev` / `deploy:prod` (`sam build && sam deploy --config-env <env>`; the owner's step, see [Deploying](#deploying)) and `npm run logs:dev` (`sam logs --tail`).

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

`APP_ENV` selects the environment: `local`, `dev`, `staging` or `prod`. Each deployed environment is its own AWS project (account) in `eu-north-1`, see [AWS account setup](#aws-account-setup-sam-migration). Templates of the variables each one reads live in [`env/`](env/) (`local.env.example`, `dev.env.example`, `staging.env.example`, `prod.env.example`).

**Nothing is set by hand.** Deployed values come from [`template.yaml`](template.yaml); secrets are committed encrypted with SOPS + age (`secrets/<env>.enc.yaml`) and pushed to SSM Parameter Store by `scripts/aws-secrets.sh` (see [`secrets/README.md`](secrets/README.md)). `.env` and `.env.*` are git-ignored; only the `env/*.example` templates are committed.

| Environment | AWS project (CLI profile) | Deployed from |
|---|---|---|
| local | none (DynamoDB Local, `npm run local`) | your machine |
| dev | `imontour-dev` | `develop` branch |
| staging | `imontour-staging` | `staging` branch |
| prod | `imontour-prod` | `v*` tags |

### Variables

| Variable | Required | Environments | Meaning | Default |
|---|---|---|---|---|
| `APP_ENV` | yes | all | `local`, `dev`, `staging` or `prod` | none |
| `PORT` | no | local server only | HTTP port | `3000` |
| `DYNAMODB_TABLE` | yes | all | DynamoDB table name (`imontour-<env>`) | none |
| `AUTH_ISSUER` | yes | all | Expected token `iss` (Cognito: `https://cognito-idp.eu-north-1.amazonaws.com/<user-pool-id>`) | none |
| `AUTH_AUDIENCE` | yes | all | Expected token `aud`, or `client_id` for a Cognito access token (Cognito: the app client id) | none |
| `AUTH_JWKS_URL` | exactly one of this and `AUTH_JWT_SECRET` | dev, staging, prod | Public signing keys URL used to verify tokens | none |
| `AUTH_JWT_SECRET` | exactly one of this and `AUTH_JWKS_URL` | local | HS256 shared secret that `npm run token` signs with. Secret | none |
| `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `APPLE_CLIENT_ID` | no, all four or none | dev, staging, prod | Let `DELETE /v1/me` revoke the user's Sign in with Apple token (see [Account deletion and Apple](#account-deletion-and-sign-in-with-apple)). Team id, key id and contents of the `.p8` key (newlines may be written `\n`), and the app's bundle id. The key is a secret. Without them the revoke is skipped | none |
| `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY`, `APNS_TOPICS` | no, all four or none | dev, staging, prod | Let the API send push notifications over APNs (see [Push notifications](#push-notifications-devices)). Team id, key id and contents of the `.p8` key with the Apple Push Notifications service enabled (newlines may be written `\n`), and a comma-separated list of the bundle ids the API sends for (each is an `apns-topic`; a device may only register with one of them). The key is a secret. Without them devices still register, and the test-push route answers 503 | none |
| `ADMIN_API_KEY` | no | dev, staging, prod | Turns on the operator-only `POST /v1/admin/export` (see [Data export](#data-export-operator-only)) and `POST /v1/admin/announcements` (see [Announcements](#announcements-operator-only)). At least 32 characters. Secret. Unset: the routes do not exist (404) | none |
| `USER_POOL_ID` | no | dev, staging, prod (users function) | Cognito user pool whose user `DELETE /v1/me` deletes. Set by `template.yaml` | none |
| `APPLE_AUDIENCES`, `GOOGLE_AUDIENCES` | no | sign-in trigger function only | Comma-separated allowed `aud` of Apple and Google ID tokens; from the `AppleAudiences`/`GoogleAudiences` template parameters. Empty: that provider is off | none |
| `SECRETS_PATH` | dev, staging, prod (users and admin functions) | dev, staging, prod | SSM parameter path the secrets are read from at cold start, e.g. `/imontour/dev/`. Set by `template.yaml` | none |
| `AWS_ENDPOINT_URL_DYNAMODB` | local only | local | DynamoDB Local endpoint, read by the AWS SDK. In `.env` it is `http://127.0.0.1:8000`; `npm run local` refuses to start without it. Also set locally: `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` (any value; the SDK wants credentials, DynamoDB Local ignores them) | `http://127.0.0.1:8000` (scripts and tests) |

**Secrets, deployed:** the `APPLE_*`, `APNS_*` and `ADMIN_API_KEY` values are not environment variables in AWS (CloudFormation cannot put SecureStrings into them). At cold start the users function reads `apple/team-id`, `apple/key-id`, `apple/private-key`, `apple/client-id`, `apns/team-id`, `apns/key-id`, `apns/private-key` and `apns/topics`, and the admin function reads `admin-api-key`, as SecureString parameters under `SECRETS_PATH` (`GetParameters` by exact name, decrypted; `src/handlers/container.ts`). SSM is then the only source: a parameter that does not exist leaves its feature off, as an unset variable does. With `APP_ENV=local` nothing is read from SSM and the environment variables above apply.

Checks at startup (a violation throws a `ConfigError` naming the variable):

- `AUTH_JWKS_URL` and `AUTH_JWT_SECRET` are mutually exclusive, and one of them is required.
- `ADMIN_API_KEY` must be at least 32 characters; the four `APPLE_*` variables must be set together or not at all.
- `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY` and `APNS_TOPICS` must be set together or not at all; `APNS_TOPICS` needs at least one bundle id.
- Empty strings count as unset.

## Auth

The iOS app signs in through an **Amazon Cognito** user pool (defined in [`template.yaml`](template.yaml): pool `imontour-<env>`, Lite tier, iOS app client `imontour-<env>-ios`) and sends the Cognito token as `Authorization: Bearer <jwt>`. The API verifies the token locally (no call to Cognito) using the pool's `AUTH_JWKS_URL`, and enforces `iss`, `aud` and `exp`. From Phase 3, API Gateway checks the token before the function runs, so a bad token never reaches Lambda.

If the signing keys cannot be fetched (JWKS timeout, network error, non-200 or invalid JWKS response), authenticated routes answer **503** `service_unavailable` instead of 401, so an outage at the key endpoint does not sign users out. Clients should retry a 503 and only treat a 401 as "signed out". A token whose key id is not in the JWKS is still 401.

Locally, `npm run token` signs an HS256 token with `AUTH_JWT_SECRET` (needs `APP_ENV=local`, `AUTH_ISSUER` and `AUTH_AUDIENCE` set to the same values as the server).

### Sign in with Apple and Google

Sign-in is **native Apple or Google only** (no email and password), through Cognito's custom auth flow. Design: [`docs/superpowers/specs/2026-12-11-native-social-sign-in-design.md`](docs/superpowers/specs/2026-12-11-native-social-sign-in-design.md). The API itself is not in the sign-in path. What the iOS app does:

1. Sign in natively: `ASAuthorizationAppleIDProvider` (scope `email`; keep `identityToken` and `authorizationCode`) or the GoogleSignIn SDK (keep `idToken`).
2. Read `sub` from that ID token (decode only) and form the Cognito username `apple_<sub>` or `google_<sub>`.
3. Cognito `SignUp` with that username, a random throwaway password (never used: password sign-in is off), `UserAttributes` `email` = the token's `email` claim (omit it if the token has none; any other value is rejected) and `ValidationData` `{ provider, token: <provider ID token> }` (each value at most 2048 characters; real Apple and Google tokens fit). Success creates a confirmed user; `UsernameExistsException` means a returning user, carry on.
4. `InitiateAuth` with `AuthFlow: CUSTOM_AUTH` and `USERNAME`, then `RespondToAuthChallenge` with `ANSWER` = the same provider ID token. Cognito returns ID, access and refresh tokens. One native sheet per sign-in.
5. Call the API with the **Cognito ID token** (`Authorization: Bearer`). Only the ID token carries `email`/`email_verified`.
6. Refresh with `REFRESH_TOKEN_AUTH`; Apple and Google are not involved again.

A failed check comes back from Cognito as `Sign-in failed`, on purpose without detail; the reason is in the `imontour-<env>-auth-triggers` logs. The same Apple or Google account always lands in the same account; the other provider creates a separate one (no linking, backlog 32).

How it is enforced (`src/handlers/authTriggers.ts`, `src/adapters/auth/ProviderTokenVerifier.ts`): the pre sign-up trigger creates a user only for the owner of the token whose `sub` is in the username, auto-confirms it, and marks the email verified only when the provider says so and it equals the token's email. The challenge accepts a fresh token for the same account, **once**: the first sign-in with a token records the SHA-256 of its decoded signature bytes in the table (not of the token text, which can be re-spelled and still verify) (`USEDTOKEN#<hash>`, removed by DynamoDB TTL after 15 minutes), and the same token is refused after that, so a leaked token can't be replayed. Sign-up does not use the token up. If the table can't be written, sign-in fails rather than skipping the check. Tokens must be RS256, from Apple's or Google's issuer, for one of the stage's allowed audiences, unexpired and issued at most 10 minutes ago (60 s clock tolerance). Cognito sends no email. The app client may write only `email` (needed to send it at sign-up), never `email_verified`: an email changed later through Cognito arrives unverified, and the API ignores unverified emails.

Allowed audiences are template parameters, set per environment in `samconfig.toml` (not secrets): `AppleAudiences` (the app's bundle IDs) and `GoogleAudiences` (the Google iOS OAuth client IDs), comma-separated. `GoogleAudiences` must be the `aud` the app's Google tokens actually carry: the iOS client ID, unless the app sets a `serverClientID` in GoogleSignIn, in which case it is that web client ID. Empty turns that provider off.

One-time setup outside the repo: enable Sign in with Apple on each environment's app ID in the Apple Developer account, and create an iOS OAuth client per bundle ID in Google Cloud.

`GET /v1/config` and `GET /v1/health` are public; everything under `/v1/trips` and `/v1/me` requires a token.

### Session

After sign-in the app holds three Cognito tokens. Lifetimes are set on the app client in [`template.yaml`](template.yaml) (`UserPoolClient`):

| Token | Lifetime | Use |
|---|---|---|
| ID token | 60 minutes | Sent to the API as `Authorization: Bearer`. Keep it in memory |
| Access token | 60 minutes | Cognito's own user calls. The API does not accept it as a substitute (it has no `email`) |
| Refresh token | 30 days from sign-in, fixed | Gets new ID and access tokens without Apple or Google. Keep it in the Keychain |

Rules for the iOS app:

1. **Refresh** with Cognito `InitiateAuth`, `AuthFlow: REFRESH_TOKEN_AUTH`, `AuthParameters: { REFRESH_TOKEN }`, a few minutes before the ID token's `exp` or after a 401. The response has new ID and access tokens and no new refresh token (rotation is off).
2. **401 from the API:** refresh once and retry the request once. If the refresh itself is refused (`NotAuthorizedException`), the session is over: clear the tokens and show sign-in. Never sign the user out for anything else.
3. **503, other 5xx, timeouts, no network,** at the API or at Cognito: keep the session and retry with backoff. A 503 means the API could not fetch signing keys (see [Auth](#auth)), not that the token is bad.
4. **After 30 days** the refresh token expires and rule 2 shows sign-in: one tap on Apple or Google, same account. The 30 days count from sign-in, not from the last use; a session that slides with activity needs refresh token rotation (backlog 33).
5. **Sign out** (this device): Cognito `RevokeToken` with the refresh token (revocation is on), then clear the tokens. An ID token already issued stays valid at the API until its `exp` (at most an hour), because the API checks tokens without asking Cognito; dropping it from memory is what ends it on the device.
6. **Sign in with Apple credential check:** on every launch and on `ASAuthorizationAppleIDProvider.credentialRevokedNotification`, call `getCredentialState(forUserID:)` with the Apple user id (the `sub` after `apple_`). If it is `.revoked` or `.notFound`, sign out as in rule 5. Apple expects this; Google has no equivalent requirement.
7. **Account deletion:** `DELETE /v1/me` (with `X-Apple-Authorization-Code` for Apple), then clear the tokens on this device. The Cognito user is deleted, so every refresh token dies; an ID token still held elsewhere behaves as described under [Profile endpoints](#profile-endpoints).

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

### Announcements (operator only)

`POST /v1/admin/announcements` pushes a message to every device with `preferences.announcements` true. Same key as the export, also outside `openapi.yaml` and in the Bruno **Admin** folder ([design](docs/push/decisions.md), decision 5).

```sh
curl -s -X POST https://<api>/v1/admin/announcements \
  -H "Authorization: Bearer $ADMIN_API_KEY" -H 'Content-Type: application/json' \
  -d '{"title":{"en":"News","pt-BR":"Novidades"},"body":{"en":"Something new","pt-BR":"Algo novo"},"dryRun":true}'
```

- `title` (up to 100 characters) and `body` (up to 500) map a locale to text; `en` is required and is what any other locale gets. A device in `pt-BR` takes `pt-BR`, else `pt`, else `en`.
- Optional: `platforms` (`ios`, `ipados`, `macos`), `minAppVersion` (`1.2.0`), `locales` (`pt` takes `pt-BR` too), `sendAt` (ISO 8601, at most 30 days ahead). `dryRun` is required (`true` or `false`). Unknown fields are refused, and the body is at most 8 KB.
- `dryRun: true` answers `{ dryRun, devices }` and stores nothing. Otherwise 202 `{ id, sendAt, devices }`; `devices` is the count now, not a promise.
- One announcement per environment every 24 hours, counted from when it is accepted: a second is 429 with `Retry-After`.
- The 15-minute push tick sends it in paced batches (dev and staging take about 100 devices per tick), each device once. It stops 7 days after `sendAt`. Without APNs credentials nothing is sent.
- The payload is `kind: "announcement"` with literal `title` and `body`; never put personal or trip content in them. Devices registered before this shipped join the audience at their next registration.

### Account deletion and Sign in with Apple

Apple requires an app that offers Sign in with Apple to **revoke the user's token** when they delete their account. The identity provider does not do that, and a native sign-in gives us no refresh token, so the app sends a fresh authorization code on deletion:

1. The app asks Apple for a new authorization (`ASAuthorizationAppleIDProvider`, `authorizationCode`) right before calling delete. A code is single-use and lasts about 5 minutes.
2. It calls `DELETE /v1/me` with the header `X-Apple-Authorization-Code: <code>`. Apps that signed in another way omit the header.
3. After deleting the data, the API signs a short-lived client secret (ES256, from `APPLE_*`), exchanges the code at `https://appleid.apple.com/auth/token` and revokes the resulting refresh token at `/auth/revoke`.

Revoking is best effort, like the identity provider cleanup: a failure is logged (`apple token revoke failed (request <id>)`) and the answer is still 204, because the data is already gone. **Not verified against Apple yet**: the first real check is to sign in with a TestFlight build, delete the account with the header, then confirm the app disappears from Settings > Apple Account > Sign in with Apple. The `APPLE_CLIENT_ID` must be the bundle id the code was issued for. Create the key in Apple Developer > Keys with Sign in with Apple enabled; it does not expire (unlike a web client secret).

### Users and identities

Our user id does not depend on the identity provider. A token only proves "issuer X says subject Y"; the API maps that pair to its own `users.id` and uses only that id (trips reference `users.id`, never the provider subject).

```
Bearer token -> verifier -> { issuer, subject, email? }
             -> user resolver (find-or-create in `identities`) -> users.id
             -> routes (trips, /v1/me)
```

- **Provisioning is automatic.** The first authenticated request for an unknown `(issuer, subject)` creates the user (and copies the token's verified `email`, if any). It is safe under concurrent first requests: one user is created, the others pick it up. Each identity has an owner item (`IDENTITY#<issuer>#<subject>` / `OWNER`, holding the user id); the first request writes it together with the user's profile and identity items in one DynamoDB transaction, on the condition that it does not exist yet. A request that loses the race has its whole transaction cancelled (none of its items is written) and returns the winner's user id. Lookups are one strongly consistent `GetItem` on that key, so a user just created is found at once.
- Only `iss`, `sub` and optionally `email` are read from the token, never provider-specific claims, so both sign-in methods on the user pool (Apple, Google) need no code here. The email is kept only when `email_verified` is `true` (or the string `"true"`, as Sign in with Apple sends it), so an unverified address never lands on an account or matches an admin export. Users cannot write `email_verified` on the user pool, so an email changed through Cognito arrives unverified and is ignored. The subject is opaque (1-255 characters).
- Accounts are **never linked by email** (an unverified email would allow account takeover). Linking a second identity to a user is a future, explicit action.
- Storage: one DynamoDB table holds users, identities (in the user's partition, plus the owner item above keyed by `(issuer, subject)`), trips and devices; see `src/adapters/dynamo/`. No code reads the `GSI1` index any more.

### Profile endpoints

- `GET /v1/me`: the profile (`id`, `displayName`, `email`, `locale`, `createdAt`, `updatedAt`).
- `PATCH /v1/me`: change `displayName` (max 100 characters) and/or `locale` (a BCP 47 tag such as `en-GB`). Absent fields are unchanged, `null` clears, at least one field is required (422 otherwise). `id` and `email` cannot be changed.
- `DELETE /v1/me`: hard-deletes the user (and, with `X-Apple-Authorization-Code`, revokes the Sign in with Apple token); their trips, identities and devices go with it, and so do the identity owner items, so signing in again creates a new user (204). Required by Apple for apps with Sign in with Apple. The `DeleteAccount` use case deletes the data first; afterwards the identity provider is asked to delete the sign-in account through the `IdentityProviderAdmin` port (`CognitoIdentityProviderAdmin` deletes the user-pool user, found by `sub` with `ListUsers` so it does not count as monthly activity; `createIdentityProviderAdmin` builds it from `USER_POOL_ID`, and without it, as in local runs, nothing is deleted there; the users function wires it in `src/handlers/container.ts`). Provider cleanup is best effort: a failure is logged and the request still answers 204.

A token that is still valid after deletion (it lives until `exp`) provisions a fresh, empty account on the next request, so `GET` and `PATCH /v1/me` do not answer 404 for it; 404 only appears in a race with a concurrent delete. Repeating `DELETE /v1/me` with such a token is 204 again (idempotent, never 404). Clients should drop the session after a successful delete.

### Push notifications (devices)

The API sends push notifications to the iOS app over APNs directly (no Firebase; see the iOS repo's ADR-0025 and `docs/api/push-requirements.md`). Stage 1 is built: the device records, the endpoints and the sender. The reminder tick, the 90-day device retention and the announcement tool ([Announcements](#announcements-operator-only)) are built and wait on the owner's deploy (stage 1 design: `docs/superpowers/specs/2026-11-26-push-devices-design.md`; stages 2 and 3: `docs/push/decisions.md`).

- `PUT /v1/me/devices/{installId}`: register or update this install's device (APNs token and environment, platform, app version, locale, time zone, `lastActiveAt` and a flat `preferences` object). Idempotent. If the id belongs to another user the record moves to the caller. A user keeps at most 20 devices (the least recently active are dropped). `422` names the field that is out of range; a non-UUID `installId` is `404`.
- `DELETE /v1/me/devices/{installId}`: always `204`, also when the record is missing or someone else's (which is not revealed and not touched).
- `POST /v1/me/devices/{installId}/test`: sends a literal "Test notification" to the caller's own device, to check delivery on a real phone. `404` in production (`APP_ENV=prod`) and for a device that is missing or not the caller's; `409` when APNs rejected the token (the record is removed); `502` when APNs did not deliver; `503` when the server has no APNs credentials.
- Account deletion removes the user's devices (every item in the user's DynamoDB partition, plus the install → owner items).
- Storage: `DynamoDeviceRepository` keeps each record in its owner's partition (`USER#<id>` / `DEVICE#<installId>`) and an `INSTALL#<installId>` / `OWNER` item naming the owner, so a re-register by another account finds and moves the record in one transaction.
- Retention: every upsert sets `expiresAt` 90 days ahead (the server's clock) on both items, and the table's TTL removes a device not registered again for that long, typically within a few days. Until it does, the device is gone for the API: the push target lookup, the 20-device cap and the reminder tick ignore it, and the same install registering again starts a fresh record. The admin export and account deletion still see it, since it is still stored. Devices registered before retention existed carry no `expiresAt` and stay until their next registration sets one.

**Trip reminders (the tick).** `PushTickFunction` (`src/handlers/pushTick.ts`, no route) runs every 15 minutes from an EventBridge Scheduler schedule. It first recomputes the reminders of every user with a reschedule mark (`pk=RESCHEDULE`, written by every trip write before the write, and in the same transaction as every device upsert or removal), then sends what fell due in the last 3 hours: a "trip starts in N days" reminder at 09:00 and a "leaving soon" one, in the device's own time zone, with localized alert keys (`PUSH_TRIP_START_*`, `PUSH_LEAVING_SOON_*`). Each reminder is a ledger row (`USER#<id>` / `REMINDER#<id>`, kept 30 days by TTL) and a due pointer (`DUE#<UTC hour>`), so it is sent once (a crash or timeout after APNs accepted it can resend it; the collapse id then replaces the first on the phone) and an edited trip replaces its pending reminders. A device whose app already scheduled the same trip revision locally is skipped. The tick stops starting work after 45 s and paces itself to half the table's capacity (`TICK_READ_UNITS_PER_SECOND`, `TICK_WRITE_UNITS_PER_SECOND`); whatever is left waits for the next tick. Without APNs credentials it still keeps the ledger and sends nothing. Rules: `src/domain/push/Reminder.ts`; use cases: `src/application/push/`; decisions: `docs/push/decisions.md`.

**Apple Developer setup (once per team).** Create a key under Keys with the *Apple Push Notifications service (APNs)* capability, download the `.p8` once, and note its key id and the team id. One key serves all three environments. Each App ID (`com.blackbird.imontour.dev`, `.staging` and the production id) needs the Push Notifications capability. Set `APNS_TEAM_ID`, `APNS_KEY_ID`, `APNS_PRIVATE_KEY` and `APNS_TOPICS` (for example `com.blackbird.imontour.dev,com.blackbird.imontour.staging`) on the deployment.

**The topic is per device.** The app sends its `bundleId` in the `PUT`, and the record keeps it as its `apns-topic`, so builds with different bundle ids can share one deployment (for example dev and staging builds against one deployment) and a Staging token is never sent with the Production topic. When `APNS_TOPICS` is set, a `bundleId` outside the list is a `422` naming the field, which catches a typo before it stores a token that can never receive. Without `APNS_TOPICS` any well-formed bundle id is stored (push is off anyway).

The sender is `src/adapters/push/ApnsSender.ts` (ES256 provider token with `jose`, signed at most once per 50 minutes, HTTP/2 through `node:http2`). A `410`, `BadDeviceToken` or `DeviceTokenNotForTopic` answer means the token is dead; anything else is a retryable failure. Tests use a fake transport and a fake sender, so no test talks to Apple.

### Swapping auth providers later

The API is configured for **one issuer** today. Multi-issuer support (`AUTH_ISSUERS` as a list, each with its own JWKS) is deliberately not built yet; this is the documented swap path:

1. Add the new issuer and its JWKS to config (this is the part that needs multi-issuer support: the verifier would pick the key set by the token's `iss`).
2. Run a one-off script that inserts `identities` rows (new issuer, new subject, existing `user_id`). No trip data moves.
3. Remove the old issuer from config.

## AWS account setup (SAM migration)

One-time setup for the AWS account the SAM stack deploys to (`eu-north-1`).

**AWS's own budgets in dev** (created by AWS with the Free plan, not by this repo; they count cost after credits, so they stay quiet while credits pay):

- `My Zero-Spend Budget`: emails as soon as actual spend passes $0.01 in a month.
- `Free plan credits usage`: tracks usage before credits against the $120 Free plan credits (Dec 2026 to Jun 2027) and emails at 25%, 50%, 80% and 100%, plus a 100% forecast alert.
- Cost Anomaly Detection: monitor `imontour-services` (per service) with a daily email for anomalies of $1 or more.
- The account is on the Free plan: AWS stops the account instead of billing when credits or the 6 months run out. A budget only alerts and never stops spend. On the Paid plan, set a spend limit in AWS Settings to pause resources at a cap.
- CloudWatch billing alarms are not used: the organization's SCPs block SNS in `us-east-1`, which those alarms need.

**Deploy identity** ([`bootstrap.yaml`](bootstrap.yaml), stack `imontour-bootstrap`, deployed by hand once per account, termination protection on):

- GitHub Actions OIDC provider. No access keys are stored anywhere.
- `imontour-github-deploy`: assumed by GitHub Actions only on that project's trigger (see below). It can only run change sets on `imontour-api-*` stacks, write to the artifacts bucket, and pass the execution role to CloudFormation.
- `imontour-cfn-execution`: the role CloudFormation uses (`sam deploy --role-arn`) to create Lambda, DynamoDB, API Gateway, Cognito, logs and `imontour-api-*` function roles. Every function role it creates must carry the `imontour-api-function-boundary` permissions boundary (DynamoDB on `imontour-*` tables, logs, X-Ray, and reading SSM parameters under `/imontour/`). Only `AWSLambdaBasicExecutionRole` and `AWSXRayDaemonWriteAccess` may be attached, and roles may only be passed to Lambda. So a deploy from `develop` cannot create an admin role. **`template.yaml` must set `Globals.Function.PermissionsBoundary`** to the stack output `FunctionBoundaryArn`, or deploys fail.
- `imontour-cfn-execution` may also expand the SAM transform (`cloudformation:CreateChangeSet` on `transform/Serverless-2016-10-31` only), which `sam deploy --role-arn` needs, tag the HTTP APIs and their stages (`apigateway:TagResource`/`UntagResource`, which the GET/POST/… actions don't cover), and set up log delivery (`logs:CreateLogDelivery` and friends, which take no resource ARN), which the HTTP API's access logs need.
- An artifacts bucket that deletes objects after 30 days. Use it as `s3_bucket` in `samconfig.toml` instead of `resolve_s3`.

Deployed in all three projects (2026-12-11); dev updated 2026-12-12. **Re-run it in staging and prod before their first app deploy**: the SSM and Cognito permissions in the boundary, log delivery, the SAM transform and API Gateway tagging were added after that. To deploy or update it in one project (safe to re-run):

```sh
scripts/aws-bootstrap.sh <dev|staging|prod>
```

Each project's deploy role trusts only that environment's GitHub trigger: dev = pushes to `develop`, staging = pushes to `staging`, prod = `v*` tags. The script prints the stack outputs and turns on termination protection.

CloudFormation runs this stack as `imontour-bootstrap-cfn`, a service role the script creates first because it must exist before the stack. It can only manage the GitHub OIDC provider, the two roles above, the boundary policy and `imontour-bootstrap-*` buckets. It is needed because the organization's sign-in sessions cannot be forwarded to CloudFormation ("security token included in the request is invalid").

People sign in with `aws login`, one profile per project: `imontour-dev`, `imontour-staging`, `imontour-prod` (the daily team-member identity), never IAM users. Account IDs and how to sign in again are in [docs/aws-account-setup.md](docs/aws-account-setup.md).

**Guardrails per project** (run once per project, before anything else is deployed there; safe to re-run):

```sh
scripts/aws-guardrails.sh <dev|staging|prod> <alert-email> [monthly-budget-usd]
```

It creates the CloudFormation service role `imontour-guardrails-cfn`, the stack `imontour-<env>-guardrails` ([`infra/aws/guardrails.yaml`](infra/aws/guardrails.yaml): an SNS email topic and CloudWatch alarms, prod 6 and dev/staging 2 each, so 10 free alarms in total) and the budget `imontour-<env> spend before credits`: this project's share of the $10/month cap in total (default dev $2, staging $2, prod $6), counted before credits. It emails when the month's cost passes $0.50, passes 80% of the share, or is forecast to pass the share. Re-running updates the limit and the alerts. Confirm the SNS subscription email once per project.

## Deploying

Deploys go through CloudFormation: `sam deploy` with the stack `imontour-api-<env>` and the role from that project's bootstrap stack. GitHub Actions does it on the environment's trigger (`develop`, `staging`, `v*` tags, see [CI and deploys](#ci-and-deploys)); it can also be done by hand for dev, as below. To deploy from a laptop you need the tools `brew install aws/tap/aws-sam-cli sops age` and a signed-in profile (`aws login --profile imontour-<env>`, [account setup](docs/aws-account-setup.md)). Dev is live since 2026-12-12 at `https://t7tass5tdd.execute-api.eu-north-1.amazonaws.com` (stack outputs in the [plan](docs/superpowers/plans/2026-12-11-serverless-sam-migration.md), 5.2).

[`template.yaml`](template.yaml) takes one parameter, `Stage` (`dev`, `staging` or `prod`), and creates per stage: the table `imontour-<stage>` (provisioned capacity inside the free tier: dev and staging 5 RCU/5 WCU, prod 15/15, one local secondary index `lsi1` that shares the table's capacity; retained if the stack is deleted, except when the deploy that creates it fails, deletion protection in prod), the Cognito user pool and iOS client (retained the same way), the HTTP API `imontour-<stage>-api` with the Cognito JWT authorizer, stage throttling (dev/staging 10 rps burst 20, prod 50 rps burst 100) and access logs, four functions `imontour-<stage>-{trips,users,system,admin}` (Node 22, arm64, 256 MB, esbuild bundles of `src/handlers/*.ts`), and 14-day log groups. Health, config and the two admin routes are public at the gateway (admin checks its own key). The admin function reads the table and may write only the `ANNOUNCEMENT` and `ANNOUNCEMENT_LIMIT` partitions. Secrets are SecureString parameters under `/imontour/<stage>/`, read at cold start: the users function may read only `apple/*` and `apns/*`, the admin function only `admin-api-key`. `sam build` bundles `src/handlers/{trips,users,system,admin,authTriggers}.ts` with esbuild, which SAM finds only on `PATH`: after `npm ci`, run `PATH="$PWD/node_modules/.bin:$PATH" sam build` (esbuild is a dev dependency). `sam validate --lint` checks the template.

[`samconfig.toml`](samconfig.toml) holds one section per environment: stack `imontour-api-<env>`, Region `eu-north-1`, the local `aws login` profile `imontour-<env>`, and that project's artifacts bucket and `imontour-cfn-execution` role (from its `imontour-bootstrap` stack outputs). Staging and prod show the change set and ask before applying it; dev applies straight away. To deploy (the owner's step): `sam build && sam deploy --config-env dev`. `sam validate` (lint on by default) checks the template now.

### Deploying dev by hand

On the stop list: the owner runs these, signed in with `aws login --profile imontour-dev`. In order:

1. **Guardrails** (`scripts/aws-guardrails.sh dev <alert-email>`): the $2 budget and the alarms. Already deployed; re-run only to change them.
2. **Bootstrap** (`scripts/aws-bootstrap.sh dev`): brings `imontour-bootstrap` up to date with [`bootstrap.yaml`](bootstrap.yaml) (IAM only, free). Needed once before the first app deploy.
3. **Secrets** (optional for a first deploy: a missing secret only turns its feature off): `scripts/aws-secrets.sh dev --dry-run`, then `scripts/aws-secrets.sh dev`. See [`secrets/README.md`](secrets/README.md).
4. **App**: `npm ci`, then `npm run deploy:dev` (`sam build && sam deploy --config-env dev`). Then `aws cloudformation describe-stacks --stack-name imontour-api-dev --profile imontour-dev --query 'Stacks[0].Outputs'` lists the API URL, user pool, client id, issuer and table name.

To remove it again: `sam delete --stack-name imontour-api-dev --profile imontour-dev --region eu-north-1`. The table and the user pool stay (they are retained); delete them separately if you mean to.

The previous setup (Vercel functions, Supabase Postgres, `npm run migrate`) is retired; its files are in [`graveyard/vercel/`](graveyard/vercel/README.md) and [`graveyard/supabase/`](graveyard/supabase/README.md), and the old deploy steps are in git history (this README at commit `b422991`). The Supabase project itself still exists but nothing deploys to it.

### CI and deploys

| Workflow | Runs on | What it does |
|---|---|---|
| [`ci.yml`](.github/workflows/ci.yml) | every pull request, pushes to `main`, and inside `deploy.yml` | format, lint, type-check, tests (with DynamoDB Local), OpenAPI, collection and legal checks; `sam validate --lint` and `sam build`. No AWS credentials |
| [`deploy.yml`](.github/workflows/deploy.yml) | pushes to `develop`, `staging` and `v*` tags; by hand (`workflow_dispatch`) on one of those refs | runs `ci.yml`, builds in a job with no AWS access, then `sam deploy`s the artifact to dev, staging or prod |
| [`release-please.yml`](.github/workflows/release-please.yml) | pushes to `main` | keeps the release PR open; when a release is created, starts `deploy.yml` on the new tag |

- **No stored keys.** The deploy job signs in with GitHub OIDC as `imontour-github-deploy` in that environment's project, which trusts only its own ref, in GitHub's immutable form (`repo:<owner>@<id>/<repo>@<id>:ref:...`, see `scripts/aws-bootstrap.sh`). Do not put `environment:` on the job: GitHub would change the token's subject and the role would refuse it.
- **Settings** come from [`samconfig.toml`](samconfig.toml), as they do locally; the workflow writes its credentials to the same profile name, `imontour-<env>`.
- **Merging is deploying.** A merge into `develop` deploys dev, a promotion into `staging` deploys staging, and merging the release PR deploys prod. There is no confirmation step (the change set is applied straight away).
- **npm never runs next to credentials:** the build job has no `id-token`; the deploy job runs nothing from the repo or npm, only `sam deploy` on the built artifact with `samconfig.toml`.
- **Prod:** release-please tags `vX.Y.Z` with the workflow token, and such a tag starts no `push` workflow, so `release-please.yml` dispatches `deploy.yml` on the tag. A tag that is not on `main` is refused.
- **Secrets are not deployed by CI.** The owner runs `scripts/aws-secrets.sh <env>` from a laptop (the age keys stay there). A function reads them at its next cold start.
- **Before an environment's first CI deploy:** guardrails and bootstrap must be up to date in that project (`scripts/aws-guardrails.sh`, `scripts/aws-bootstrap.sh <env>`), with the same `bootstrap.yaml` as the branch being deployed. The trusted OIDC subject was corrected in `serverless/7`, so **every project bootstrapped before that (dev included) needs one more run**, or GitHub's sign-in is refused.
- **Redeploy or roll back:** run `deploy` again from the Actions tab (or `gh workflow run deploy.yml --ref <ref>`) on `develop`, `staging` or a `v*` tag. GitHub offers this only once `deploy.yml` is on `main`. An older tag runs its own copy of the workflow and template, and `v0.1.0` has none. A failed stack update rolls back on its own.

**Set by hand in GitHub** (it cannot be kept in this repo): Settings → Actions → General → Workflow permissions → "Allow GitHub Actions to create and approve pull requests" (release-please needs it). Recommended: a ruleset for `v*` tags that limits who can create, move and delete them (anyone who can push such a tag can deploy prod; the workflow's check that the tag is on `main` only catches mistakes; release-please must stay allowed to create them), and required status checks (`verify`, `sam`) on `develop` and `staging` (not on `main`: CI does not run on release-please's PR).

### Costs and free tier

All three environments together must stay under **$10/month** (dev $2, staging $2, prod $6; budgets email before that). Region eu-north-1.

| Service | Used for | Free allowance | Beyond it |
|---|---|---|---|
| Lambda | the functions | 1M requests and 400,000 GB-seconds a month, always free | per request and GB-second |
| DynamoDB | the table, provisioned 5/5 + 5/5 + 15/15 | 25 read and 25 write units and 25 GB, always free | per unit-hour: do not raise capacity without checking the cap |
| API Gateway HTTP API | the API | **not always free**: credits pay while the projects are on the Free plan (until 2027-06-08) | about $1 per million requests |
| Cognito (Lite) | sign-in | 10,000 monthly active users | per active user |
| CloudWatch | logs (14 days), alarms | 5 GB of logs and 10 alarms | per GB and alarm |
| SSM, SNS, Budgets | secrets, alert emails | standard parameters, 1,000 emails, budgets without actions: free | |
| S3 | SAM build artifacts, deleted after 30 days | none needed: cents at most | per GB |
| GitHub Actions | CI and deploys | free for this public repository | |

### Updating the config document

Edit `config/remote-config.json` and ship it with a deploy: the system function imports it, so esbuild bundles it (there is no file to read at run time). Its `ETag` is a hash of the document, so it changes whenever a deploy changes the config.

## Testing

```sh
npm test            # vitest (everything; the DynamoDB Local suite is skipped if it is not running)
npm run test:local  # same, under the shared-resource lock, for runs that use DynamoDB Local
npm run test:api    # only the black-box HTTP suite in test/api
npm run test:coverage  # vitest with v8 coverage of src/ (text table + HTML report in coverage/)
npm run lint        # eslint
npm run build       # tsc --noEmit (type-check only)
npm run format      # prettier --write . (config in .prettierrc.json; docs and README are ignored)
npm run format:check # prettier --check . (what CI runs; fails if any file is unformatted)
```

Most tests need no database or Docker. The route, repository and auth tests that ran on Postgres were removed in Phase 1; the behaviours they covered are listed in [the removed-tests note](docs/superpowers/plans/2026-12-11-serverless-phase1-removed-tests.md). The route behaviours are ported as handler tests (`test/adapters/http/routes/`, through `defineRoutes` over in-memory use cases from `test/helpers/memoryHandlers.ts`). `test/handlers/contract.test.ts` checks that `template.yaml`, the contract (`operations.ts`) and the handlers' route tables list the same routes.

**DynamoDB Local suite.** `test/adapters/dynamo/DynamoLocal.test.ts` runs the Dynamo adapters against real DynamoDB Local (concurrent first sign-ins make one user, a token is claimed once, revision checks, a device moves between accounts, account deletion and export across more than one 25-item batch), because the in-memory fake in `test/helpers/fakeDynamo.ts` only models what the adapters send. Each run creates its own table (`imontour-test-<uuid>`, same keys as `template.yaml`) and drops it afterwards. If nothing answers at `AWS_ENDPOINT_URL_DYNAMODB`, the suite is **skipped** and a `[dynamo-local]` line says how to start it:

```sh
npm run dynamo:up
npm run test:local     # or: scripts/resource-lock.sh run --owner <tag>/<id> -- npm test
npm run dynamo:down
```

The container is a shared resource: wrap runs that use it in `scripts/resource-lock.sh run` (`test:local` does), so two sessions do not use it at once. CI starts its own, so the suite runs there too.

### Black-box API tests (`test/api`)

`test/api` talks to a base URL over **real HTTP** and checks the whole contract: config ETag/304, auth failures, the trip lifecycle with `ETag`/`If-Match`/`Location`, pagination, 412/413/415/422/428, per-user isolation, `/v1/me` and the error shape.

- **Default (`npm test`, CI):** skipped. To run it against the local server (`npm run local`; also set `API_TEST_TOKEN_OTHER=$(npm run -s token <another-uuid>)`): `API_BASE_URL=http://localhost:3000 API_TEST_TOKEN=$(npm run -s token) API_TEST_ALLOW_REMOTE=1 npm run test:api` (the opt-in is needed even for localhost).
- **Remote:** to check a running server (dev or staging), set all of:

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
| `test/application` | ETag/If-Match parsing and formatting |
| `test/auth` | Sign in with Apple token revocation |
| `test/env.test.ts`, `test/env.examples.test.ts` | Config loading and checks, `env/*.example` drift |
| `test/api` | Black-box contract suite over real HTTP (opt-in remote server) |
| `test/openapi.test.ts`, `test/collection.test.ts` | OpenAPI document and Bruno collection generation |
| `test/legalPages.test.ts`, `test/smoke.test.ts` | Legal page rendering, test setup |

## OpenAPI

[`openapi.yaml`](openapi.yaml) is generated from the Zod schemas and operation declarations in `src/adapters/http/contract/` (`operations.ts`, with `@asteasolutions/zod-to-openapi`). A new route goes into `operations.ts`, a handler's route table and `template.yaml`; the contract test fails until all three agree. Regenerate it with `npm run openapi` and commit the result; CI runs `npm run openapi:check` and fails if it is out of date.

Operation ids: `listTrips`, `createTrip`, `getTrip`, `replaceTrip`, `renameTrip`, `deleteTrip`, `getMe`, `updateMe`, `deleteMe`, `putDevice`, `deleteDevice`, `testDevicePush`, `getConfig`, `getHealth`.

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

| Environment | `baseUrl`                                                 | Notes                                                                |
| ----------- | --------------------------------------------------------- | -------------------------------------------------------------------- |
| `local`     | `http://localhost:3000`                                   | token: `npm run -s token`                                            |
| `dev`       | `https://t7tass5tdd.execute-api.eu-north-1.amazonaws.com` | the `imontour-api-dev` stack's API Gateway URL (its `ApiUrl` output) |
| `staging`   | `https://imontour-staging.invalid`                        | placeholder: set the real URL in `src/bruno.ts` once it exists       |
| `prod`      | `https://imontour-prod.invalid`                           | placeholder, same                                                    |

Variables: `baseUrl` (per environment), the secrets `token`, `adminApiKey` (the **Admin** folder's operator export) and `appleAuthCode` (optional, for **Delete the account**), and `tripId` / `etag`, which the trip requests set themselves (run **Create a trip** first). Secret values are entered in Bruno per environment and are never written to the repo.

Getting a `token`:

- **Local server:** `npm run -s token` prints one.
- **Deployed API:** users are created only by native Apple or Google sign-in (there is no password flow), so sign in from a simulator build against dev and copy its Cognito ID token. That waits on the owner's Apple and Google setup (`native-social-sign-in/8`). `dev` uses the stack's API Gateway URL until the custom domain exists ([backlog](docs/backlog.md) 1).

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
- **Text:** strings containing a NUL character or an unpaired UTF-16 surrogate are rejected with 422 (the old Postgres store could not hold them; the rule is kept so clients see the same contract).
- **Limits:** 1 MB body (413) and at most 200 destinations (422).
- **List:** `limit` defaults to 20 (max 100); `nextCursor` is an opaque string, `null` on the last page; a bad cursor is 400. Pagination never returns a duplicate, but a trip edited between page requests (for example from another device) moves to the front and can be missing from that traversal until the list is reloaded from page 1.
- `GET /v1/health` is public and never cached (`Cache-Control: no-store`). It reads from the DynamoDB table: `200 {"status":"ok"}`, or `503 {"status":"unavailable"}` if the database fails or does not answer within 3 s. The body carries no versions or error details; the reason goes to the function log. Point an uptime monitor at it (alert on anything but 200).
- **Request ids:** every response carries `X-Request-Id`: API Gateway's request id (`requestContext.requestId`), the same id as in the gateway's access log. A client-supplied `X-Request-Id` is ignored. The log line of an unexpected 500 starts with `request <id>:`, so a client report can be matched to a log entry.
- `GET /v1/config` is public, sends an `ETag` and `Cache-Control: no-cache`, and answers 304 to a matching `If-None-Match`.

## Project layout

```
src/                  hexagonal layers, see docs/architecture/layering.md
  domain/             entities, rules and domain errors (trips: document limits, revision rule, summary; users; devices)
  application/        use cases per area (trips/, users/, admin/) and the driven ports they need;
                      ports/ (Clock, IdGenerator, IdentityVerifier, IdentityProviderAdmin, AppleTokenRevoker, ...), shared/Page.ts
  adapters/
    http/             Lambda HTTP kit: defineRoutes on routeKey, body parsing, error mapping, ETags, auth from authorizer claims;
                      routes/ (one route table per area), contract/ (Zod schemas and the OpenAPI operations)
    dynamo/           DynamoDB repositories, export reader, health check, cursor encoding
    auth/             token verification (Cognito, Apple, Google), Sign in with Apple revoke, identity provider admin (Cognito)
    config/, push/    remote config (the bundled document), APNs sender
    ssm/              secrets from SSM Parameter Store (SecretSource)
    system/           system clock and random ids
  handlers/           Lambda entry points (trips, users, system, admin; authTriggers = Cognito sign-in triggers);
                      container.ts is the composition root that builds every adapter
  env.ts, uuid.ts     environment validation, shared UUID pattern
  openapi.ts, bruno.ts, collection.ts, legalPages.ts   generators
docker-compose.yml    DynamoDB Local for development and tests
template.yaml         SAM template (the app's AWS resources: table, user pool, HTTP API, functions, logs)
samconfig.toml        SAM CLI settings per environment (stack, profile, bucket, deploy role)
secrets/              SOPS-encrypted secrets per environment (README.md says how)
bootstrap.yaml        per-project deploy identity (OIDC, roles, artifacts bucket)
infra/aws/            per-project cost guardrails stack
scripts/              aws-bootstrap.sh, aws-guardrails.sh, aws-secrets.sh (SOPS secrets to SSM), token, local-server, dynamo-local-init (lib/: template reading, routing, DynamoDB Local helpers), generate-openapi, generate-collection, build-legal;
                      claim-task.sh, autopilot.sh, resource-lock.sh (working agreement)
docs/                 adr/, architecture/layering.md, features/ (PRDs), release/checklist.md, superpowers/ (older specs and plans)
GLOSSARY.md           shared domain terms
config/               remote-config.json
env/                  per-environment variable templates
graveyard/            retired Vercel, Supabase and Terraform-skeleton files (inert, see their READMEs)
.github/workflows/    CI, deploy and release-please workflows
test/                 vitest suites, mirroring src/ (domain/, application/, adapters/); helpers/ has the fakes
openapi.yaml          generated API description
bruno/                generated Bruno workspace with the API collection and environments (npm run collection)
```

## Git workflow

This repo follows a working agreement (see [`CLAUDE.md`](CLAUDE.md) and [ADR 0001](docs/adr/0001-adopt-the-working-agreement.md)). Three long-lived branches are promoted in one direction:

| Branch | Holds | Receives |
|---|---|---|
| `develop` | integrated work, always the base for new work | task PRs (untagged chores) and epic PRs |
| `staging` | what is being prepared for release | pull requests from `develop` |
| `main` | released code only, every release is tagged `vX.Y.Z` | pull requests from `staging` |

1. **Epics.** Each Task Master tag gets an `epic/<tag>` branch from `develop`, pushed without a PR; its PR into `develop` is opened only when the epic is complete and working: every task merged (a deferred task may stay out only if it waits on the owner or an outside party and the epic works without it), the latest `develop` merged in, and the build, static checks and full suite green. `develop` is merged into the epic (a merge commit, through a PR) whenever it moves.
2. **One task, one branch.** Cut it from its epic (`develop` for an untagged chore) and name it `<type>/<task-id>-<slug>`, where type is `feature`, `fix` or `chore`. Commits are Conventional Commits (`type(scope): summary`) with a `Refs: <tag>/<id>` line.
3. **PR descriptions.** A task or epic PR carries a `## Progress` checklist of every task of its epic, done ones checked and its own marked "← this PR": `npm run -s pr:progress -- <tag> --current <id>` prints it from Task Master. It is refreshed before merging.
4. **Merge gate.** A task PR merges into its epic once CI passes (format, lint, type-check, OpenAPI/collection/legal checks) and an independent review finds nothing blocking. A PR with several commits is squash-merged; one with exactly one commit gets a merge commit.
5. **Epic done.** The build, the static checks and the full test suite (`npm test`) run on the epic head, and the result and SHA go in the epic PR (re-run and updated whenever the head moves) with example requests and responses. A broken epic is never put up for merge: it is fixed first, or its PR goes back to draft until it is green. The owner merges it into `develop` with a merge commit.
6. **Promote and release.** These are the owner's steps: a PR from `develop` into `staging`, then from `staging` into `main`, then merge the release PR that release-please keeps open against `main` (it bumps the version, writes `CHANGELOG.md` and tags `vX.Y.Z`), then merge `main` back into `develop`. Promotions use merge commits. Open release items are in [`docs/release/checklist.md`](docs/release/checklist.md).

Nobody commits or pushes directly on `develop`, `staging`, `main` or an `epic/*` branch. Task claims, the autopilot pause and ledger, and the shared-resource lock are in `scripts/claim-task.sh`, `scripts/autopilot.sh` and `scripts/resource-lock.sh`. Decisions are in [`docs/adr/`](docs/adr/README.md), the shared terms in [`GLOSSARY.md`](GLOSSARY.md) and the layers in [`docs/architecture/layering.md`](docs/architecture/layering.md).

### Versions and dependency updates

- **API:** paths start with `/v1`; changes are additive, and a breaking change ships as `/v2` beside `/v1` with `Deprecation` and `Sunset` headers on the old routes. `info.version` in `openapi.yaml` is the `package.json` version, bumped at release (an API addition is a minor release). Trip documents carry their own `schemaVersion`.
- **Releases:** release-please (`.github/workflows/release-please.yml`, `release-please-config.json`) keeps a release PR open against `main`. The PR titles decide the bump: `fix` patch, `feat` minor, `feat!` or a `BREAKING CHANGE:` footer major (minor while below 1.0.0); other types release nothing. Merging the release PR tags `vX.Y.Z` and writes `CHANGELOG.md`.
- **Dependencies** are pinned to exact versions (`.npmrc` has `save-exact=true`) with `package-lock.json` committed; install with `npm ci`. Node is pinned in `.nvmrc`, npm in `packageManager`, and GitHub Actions by commit SHA.
- **Dependabot** (`.github/dependabot.yml`) opens update PRs into `develop` every week, for npm and GitHub Actions: minor and patch updates grouped in one PR, each major update in its own. They go through the same merge gate as any chore. Security updates open against `main` (Dependabot ignores `target-branch` for them) and are retargeted to `develop`.

See [CI and deploys](#ci-and-deploys) for what runs on a pull request and what a merge deploys.

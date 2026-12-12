# Backend backlog

What is left after the first deployed version, written down on 2026-10-23 so we can go through it together. Nothing here blocks local work. "Why it matters" is the reason to do it; "When" says what it waits for.

Status of the API today (2026-12-11): moving from Vercel + Supabase to AWS (DynamoDB, Cognito, Lambda) per the [serverless migration plan](superpowers/plans/2026-12-11-serverless-sam-migration.md). Vercel deploys are stopped and Supabase is no longer used by the code; dev is deployed (2026-12-12) and CI and deploy workflows exist (README, "CI and deploys"). Rows below that were written for Vercel or Supabase are superseded by the AWS stack. See [README](../README.md) for how it runs.

## 1. Before real users (decide early, costly to change later)

| # | Item | Why it matters | When |
|---|---|---|---|
| 1 | **Custom API domain** (e.g. `api.<yourdomain>`) instead of `imontour-api.vercel.app` | The iOS app will hard-code the base URL. Changing it later means an app release and a period where old apps break. A custom domain also lets us move hosts without touching the app. The same product domain carries the invite links (follow decision 4) and the support address (chat decision 2), so the API goes on `api.<domain>`. | Before the first TestFlight build. A custom domain on Vercel is allowed on Hobby. |
| 2 | **Sign in with Apple and Google on Cognito** (native sign-in + custom auth, built 2026-12-11, [design](superpowers/specs/2026-12-11-native-social-sign-in-design.md)) | Without it no real user can sign in, and every authenticated route returns 401. **To finish:** enable Sign in with Apple on the app IDs, create the Google iOS OAuth clients, fill `AppleAudiences`/`GoogleAudiences` in `samconfig.toml`, redeploy `bootstrap.yaml` (boundary now allows Cognito user deletion), deploy, then sign in with both from a device, delete the account and sign in again. | Before the first TestFlight build |
| 3 | **Revoke the Apple token on account deletion** | Apple requires that deleting an account in the app also revokes the user's Sign in with Apple token. The identity provider does not do it, so the API does: `DELETE /v1/me` takes `X-Apple-Authorization-Code` and revokes through Apple's REST API (see README). **To finish:** set the four `APPLE_*` variables, make the iOS app send the header, and verify with a real account that the app disappears from the user's Apple Account settings. | Before App Store submission |
| 4 | **Real data must not live in the `dev` schema** | Today the only environment is `dev` in the staging project. Whatever users create there would have to be migrated into the prod project at launch. | Create the prod project and cut over before users arrive. Needs Pro. |
| 5 | **Per-user limits** (max trips per user, max total size) | A trip is capped at 1 MB and 200 destinations, but one user can create unlimited trips. That is a cheap way to fill the database. | Before public release |
| 6 | **Trip document `schemaVersion` upgrade plan** | The server accepts only `schemaVersion: 1` and rejects `2` with 422. When the app needs v2, server and app must roll out in a safe order, and old app versions must keep working. | Before the first change to the trip document |
| 7 | **Privacy policy and terms URLs, App Store privacy labels** | App Store Connect requires them. We store email, locale and trip data in the EU (`eu-west-1`). Data deletion exists; data export does not. Drafts and a data inventory are in [docs/legal](legal/README.md). Hosting is decided and built: `/privacy` and `/terms` on the API domain, generated from the drafts, published only once the placeholders are filled. Data export is manual via a private operator endpoint. Still needs the legal entity and contact details, a lawyer's review, then `npm run legal`. | Before App Store submission |

## 2. Operations (mostly need a paid plan)

| # | Item | Why it matters | When |
|---|---|---|---|
| 8 | ~~**Prod Supabase project + staging/prod variable sets in Vercel**~~ | Obsolete: dev, staging and prod are separate AWS projects, configured from `template.yaml` and SSM (plan Phases 2 and 5). | |
| 9 | **Vercel Function Region next to the database** (`dub1` or `lhr1`) | The function runs in `iad1` (US East) and the database is in `eu-west-1`: about 0.45 s per database call instead of about 0.1 s. | Pro upgrade |
| 10 | **Database backups and point-in-time recovery** | Without them an accidental delete or bad migration is unrecoverable. | Pro upgrade |
| 11 | **Error tracking, log retention and alerts** | Nothing tells us the API is failing; we find out from users. Vendor choice is deferred (see the platform audit). Unexpected 500s now log `request <id>:` plus the error, so a tracker can be wired to that one place (`errorHandler`). | Before release |
| 12 | ~~**Health endpoint + uptime monitor**~~ | Done: `GET /v1/health` (database check, 200/503). Still to do: create the uptime monitor itself once the custom domain is final. | Monitor: before release |
| 13 | **Rate limiting / abuse protection** | None today. Vercel firewall rules and spend caps are the usual answer. Without a cap a loop or an attacker can run up a bill. | Before public release; likely needs Pro |
| 14 | **Release housekeeping**: delete `.local/api-test-token`, delete the retired Supabase project (which also retires the service-role key that was pasted in a chat) | Deliberately postponed until first release. | Release prep |
| 15 | **Automate or gate migrations** | Migrations are run by hand before a deploy that needs them. Forgetting one means 500s in production. A CI gate ("migrations for this change were applied") or a documented release checklist would close it. | Before the second schema change |
| 16 | **Migration rollback plan** | Migrations are forward-only. We should know, per migration, how to back out. | With #15 |
| 35 | **Scan uploads for known illegal images** (and perhaps malware) | Decided 2026-12-12: no scanning at launch ([chat decision 2](chat/decisions.md#2-moderation-and-legal-duties)); illegal images are found only when reported. Options: Microsoft PhotoDNA hash matching (free for qualifying services, apply weeks ahead, sample video frames), GuardDuty Malware Protection for S3 (priced per GB and object). | When there are real users, or sooner if the lawyer advises |

## 3. Engineering hygiene

| # | Item | Why it matters |
|---|---|---|
| 17 | **Dependency updates and `npm audit` in CI** (Dependabot or Renovate) | The API is internet-facing; known-vulnerable packages should surface automatically. |
| 18 | ~~**Verify the database certificate**~~ | Obsolete: DynamoDB is reached over the AWS SDK's HTTPS with certificate checks. |
| 19 | ~~**Pool size under serverless concurrency**~~ | Obsolete: DynamoDB has no connection pool. Its limit is provisioned capacity (plan, risk 3). |
| 20 | ~~**Request IDs in logs**~~ | Done: `X-Request-Id` on every response; 500 log lines quote it. Ordinary request logging stays Vercel's. |
| 21 | **Scheduled run of the black-box suite** against the deployed API | A cheap synthetic check: it already exists and passes. Needs a dedicated test user and token handling. |
| 22 | ~~**Swap `hono/vercel` for `@hono/vercel`**~~ | Done: `api/index.ts` imports `handle` from `@hono/vercel`. Check the first deploy answers `/v1/config`. |
| 23 | **JSON 404 for paths outside `/v1`** | Vercel answers those with its own plain-text page before the app runs. Harmless for the app; a catch-all rewrite would fix it. |
| 24 | **Trip list reads the full `destinations` data** to build summaries | Fine at realistic sizes (worst case about 100 MB per page at the 1 MB cap); extract only needed fields in SQL if trips get large. |
| 25 | **Startup failure logs the raw error object** | Low risk; log `message` and `code` only. |
| 26 | **Atomic reads of the config file** | The config file is read per request; editing in place during a write could serve a partial document. Only matters on long-running hosts. |
| 34 | **Sweep profile-less user partitions** | Items written after account deletion's first query (a device registered or a trip created mid-deletion) can stay in the user partition with no profile. Rare and unreachable; a periodic sweep of profile-less partitions could clean them up. |

## 4. Driven by the iOS app

| # | Item | Notes |
|---|---|---|
| 27 | **Offline behavior, migration of the existing local trip, the trip list** | The three open decisions in the iOS repo's ADR-0015. Each will likely change the API. |
| 28 | **Place-search proxy over GeoNames** (`/places/suggest`, `/places/search`) | Optional in the design; protects the shared GeoNames quota (10,000 a day, 1,000 an hour). Build when the app asks. |
| 29 | **Swift client generation from `openapi.yaml`** | May turn up contract changes. Operation ids are fixed. |
| 30 | **Real remote config values** | `GET /v1/config` serves `schemaVersion` and empty flags. Minimum and recommended app versions and feature flags are added when the app needs them. |
| 31 | **Agree the `503` handling with the app team** | Proposed in the README "Session" rules (2026-12-11): retry 503 and other 5xx with backoff, sign out only when a refresh is refused after a 401. Left: the app team confirms, and we check what API Gateway's JWT authorizer answers when Cognito's keys are unreachable (Phase 5). |
| 32 | **Link an Apple and a Google account of the same person** | Decided 2026-12-11: not in v1. Signing in with the other provider creates a separate account. Options when it matters: automatic by verified email (fails with Hide My Email) or an explicit "connect Google" in settings (needs an endpoint and a merge rule). |
| 33 | **Sessions that slide with activity** | Decided 2026-12-11: v1 keeps a fixed 30-day refresh token, so users tap Apple or Google again 30 days after sign-in. A session that ends only after inactivity needs Cognito refresh token rotation (check that the Lite plan includes it; the app refreshes with `GetTokensFromRefreshToken` instead of `REFRESH_TOKEN_AUTH`). |

## 5. After the move to AWS

| # | Item | Notes |
|---|---|---|
| 40 | **Sign in with Apple as a Cognito identity provider** | Not needed by the native sign-in (built). Only if a web or hosted-UI sign-in is wanted. |
| 41 | **Prod in a second Region** | Not possible on this AWS experience: all projects share eu-north-1. Revisit only if the accounts move. |
| 42 | **API Gateway URLs in the Bruno environments** | `src/bruno.ts` still points `dev` at the retired Vercel URL. After the first deploys. |
| 43 | **Lint `infra/aws/guardrails.yaml` in CI** | `sam validate --lint` fails on its W1030 warnings (`TableName`); give the parameter a `MinLength` or default, then add it to `ci.yml`. |
| 44 | **Pin the DynamoDB Local image** | `docker-compose.yml` uses `:latest`, and CI now runs it. |
| 45 | **Confirm the push localization keys with the app team** | `PUSH_TRIP_START_*` and `PUSH_LEAVING_SOON_*` and their argument order are our proposal ([reply](ios-push-answers.md)); reminders are sent with them. Rename in `src/domain/push/Reminder.ts` if the app answers differently, before the app ships its strings. |
| 46 | **Announcement audience for devices registered before push/9** | They join at their next registration, which the app sends (at most hourly) while it is used, so the audience fills as people open the app after the deploy. A one-off backfill is only worth it if an announcement must reach devices that have not been opened since. |
| 47 | **First real announcement and reminder in dev** | The admin function's write permission (limited to the `ANNOUNCEMENT` partitions) and APNs delivery from the tick are untested in AWS until the epic is deployed: send a dry run, then one announcement to a test phone, and watch a reminder arrive. |

## Things we decided not to do, and why

- **Last-write-wins for everything:** rejected; `PUT` uses `If-Match` so a second device cannot silently erase edits.
- **`If-Match` on `PATCH`:** removed from the contract, because Vercel answers it with a platform 412 after the rename was applied.
- **Row-level security policies:** RLS is on with no policies (the API connects as the table owner). Add policies only if clients ever query the database directly.

# Serverless (SAM + API Gateway) Migration Plan

> **Current plan (2026-12-11):** CloudFormation/SAM now. Moving the infrastructure to Terraform + Terragrunt comes later: see [`2026-12-11-aws-terraform-migration.md`](2026-12-11-aws-terraform-migration.md) (not scheduled).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Read first:** `docs/aws-account-setup.md` (account layout, guardrails, bootstrap stack) and the repo `CLAUDE.md` ($10/month spend cap, everything in code, help level HIGH). Where they disagree with this plan, they win.

**Goal:** Deploy the API to AWS from one `template.yaml` (SAM, deployed by CloudFormation). API Gateway routes each request straight to a plain Lambda handler. No Hono, no Vercel, no Supabase, no Terraform. Stay inside AWS's free allowances wherever they fit. **Spend cap: $10 per month in total across dev, staging and prod** (decided 2026-12-11, replaces the $0.01 zero-spend rule); the $120 Free plan credit covers what isn't free until 2027-06-08.

**Architecture:** API Gateway **HTTP API** → one Lambda per domain (`trips`, `users`, `system`, `admin`). API Gateway reads `event.routeKey` (for example `GET /v1/trips/{id}`) to pick the handler, so we don't need a router. A **Cognito JWT authorizer** on the API checks tokens before Lambda runs. The domain and infrastructure layers from `f81cedc` (services, ports, Dynamo adapters) stay as they are. Only the `application/` HTTP layer is rewritten.

**Tech stack:** TypeScript, Node 22 (arm64), AWS SAM (esbuild build), DynamoDB, Cognito, zod, `@asteasolutions/zod-to-openapi` (OpenAPI without Hono), vitest, DynamoDB Local.

## State on 2026-12-11

| Item | State |
|---|---|
| AWS CLI | ✅ v2.43.4 installed (`~/.local/bin/aws`) |
| AWS account | ✅ **New AWS experience**, Free plan, $120 credits, ends 2027-06-08. Three projects (= accounts) in eu-north-1: `imontour-dev` 534918083922, `imontour-staging` 201333676512, `imontour-prod` 482089531118. CLI profiles via `aws login --profile imontour-<env>` (the default profile has no session) |
| Guardrails | ✅ `imontour-<env>-guardrails` stacks + $0.01 budgets in all three (`scripts/aws-guardrails.sh`) |
| Deploy plumbing | ✅ `bootstrap.yaml` deployed with the scoped roles in all three projects by `scripts/aws-bootstrap.sh <env>`; each deploy role trusts only its own trigger (dev `develop`, staging `staging`, prod `v*` tags) |
| SAM CLI | ✅ 1.174.1 (Phase 0.1), with sops 3.13.3 and age 1.4.0 |
| Docker | ✅ 29.9.1 (needed for `sam local` and DynamoDB Local) |
| Node | ✅ 22.19.0 |
| Type check | ✅ clean since Phase 1 (was 100 `tsc` errors from the leftover Hono/Supabase code) |
| IaC | ✅ `template.yaml` is the deployment source (Phase 2.1); the unused Terraform skeleton is in `graveyard/terraform-skeleton/` |

## Free-allowance design (the reason for each setting)

| Service | What is free | Setting in `template.yaml` |
|---|---|---|
| Lambda | **Always free:** 1M requests + 400,000 GB-s per month | `Architectures: [arm64]` (about 20% cheaper per GB-s after the free tier), `MemorySize: 256` (≈1.6M s/month free), no provisioned concurrency |
| DynamoDB | **Always free:** 25 GB + **25 WCU / 25 RCU of *provisioned* capacity** (≈200M requests/month). **On-demand is not covered.** | Change `PAY_PER_REQUEST` → `PROVISIONED`. Until we know whether the free limit is per project or shared across the three projects, assume shared: **dev 5/5, staging 5/5, prod 15/15**, all on the table: it has no secondary index since the identity-race fix (`Mappings.StageSettings` per env). No auto-scaling above the cap. Standard table class. PITR, backups and global tables are **not free**: off everywhere. |
| Cognito | **Lite / Essentials:** 10,000 MAU free per month | `UserPoolTier: LITE`, default email sender (no SES), no SMS. Tag `app: imontour` (`UserPoolTags`), or the bootstrap deploy role denies creating it |
| API Gateway | **Not always free.** Paid from credits until 2027-06-08, then about $1 per million calls | **Decided 2026-12-11: HTTP API** (over Lambda Function URLs), inside the $10/month cap. One base URL, routing and Cognito JWT check at the edge, custom domain later. Not REST ($1.00/M vs $3.50/M). Throttle the stage (for example 50 rps, burst 100) so a runaway client can't eat the cap |
| CloudWatch | **Always free:** 5 GB of log ingestion/storage, 10 metrics, 10 alarms | `AWS::Logs::LogGroup` per function with `RetentionInDays: 14`; JSON logs at INFO level |
| SSM Parameter Store | Standard parameters are free | Apple key and admin key go here (`{{resolve:ssm:...}}`), **not** Secrets Manager ($0.40 per secret per month) |
| AWS Budgets | Free (no actions) | ✅ Done by `scripts/aws-guardrails.sh` (CloudFormation can't create budgets in eu-north-1) |
| S3 (SAM artifacts) | Pennies | ✅ Bucket from `bootstrap.yaml` with expiry; `samconfig.toml` uses its `s3_bucket`, not `resolve_s3` |

Not used: NAT Gateway, VPC Lambdas, RDS, provisioned concurrency, X-Ray active tracing in prod, Secrets Manager, custom domain with ACM + Route 53 (a hosted zone is $0.50 per month; add it at release), Lambda@Edge, StackSets, any Region other than eu-north-1.

**Plan type:** Free plan until 2027-06-08 (setup doc Phase 6 covers the upgrade decision in May 2027).

## Global constraints

- Branch from `develop` (`feature/serverless-sam`). **Do not commit, push or open a PR unless the user says so** (leave each task's changes uncommitted for review).
- Update the README in the same change as any script, env or layout change.
- The domain layer (`src/domain/**`) and the Dynamo adapters do not change, except where a task says so.
- The wire format and the error envelope `{ error: { code, message } }` stay byte-compatible with today's `openapi.yaml`, so the iOS app needs no change except the auth issuer.
- No IAM wildcards: use SAM policy templates (`DynamoDBCrudPolicy` / `DynamoDBReadPolicy` scoped to the table).

---

## Phase 0: Account and tooling

Accounts, logins, guardrails and bootstrap follow `docs/aws-account-setup.md` (IAM Identity Center is blocked on the new AWS experience). Left for this plan:

- [x] **0.1 Install tools:** (done 2026-12-11: SAM CLI 1.174.1, sops 3.13.3, age 1.4.0) `brew install aws/tap/aws-sam-cli sops age`, then `sam --version` (ask the user before installing).
- [x] **0.2** (done 2026-12-11) Setup doc Phase 4 finished: `bootstrap.yaml` deployed (scoped role) in all three projects; outputs recorded.
- [x] **0.3** (done 2026-12-11: CLAUDE.md, budgets $2/$2/$6 updated in all three projects, docs) **Raise the spend cap from $0 to $10 per month in total (all three projects together).** API Gateway is the first thing we pay for, so the zero-spend rule changes before Phase 2:
  - `CLAUDE.md`: replace "zero spend" / "budget alerts at $0.01" with a $10/month cap in total across the three projects. Free options are still preferred; anything that pushes the forecast past $10 still needs the user's OK first.
  - `scripts/aws-guardrails.sh`: give each project its share of the $10 as its `BudgetLimit`: **dev $2, staging $2, prod $6** (prod gets most of the real traffic). Take the amount as a script argument instead of hard-coding it. Alert on actual cost (before credits) above 80% of the share and forecast above 100%. Keep one early-warning notification at the first $0.50 actual, so the first real charge is still visible. Re-run the script for dev, staging and prod (it updates the existing budgets).
  - Each project can only see its own costs (budgets can't add up across projects on the new AWS experience), so the per-project shares are what keep the total under $10. The owner login can see the combined total in AWS Settings → Billing → Cost by project.
  - Update `README.md` (guardrails section) and `docs/aws-account-setup.md` (sections 4 and 5) to match.
  - **A real cap (AWS pauses the project) needs the Paid plan, and AWS's minimum is $20 per project** (or AWS's own estimate of your spend, whichever is higher). On the Free plan, AWS charges nothing, so budgets only alert. At the Paid-plan upgrade (setup doc Phase 6, May 2027), the lowest spend limit AWS allows is $20 per project (so $60 across the three, or $20 on prod alone with dev and staging limits off), which is above the $10 total. Set $20 on each project as the worst-case stop, and keep the $2/$2/$6 budgets as the early warning that keeps us at $10.

## Phase 1: Clean baseline (make `tsc` and `vitest` green)

- [x] **1.1** Delete the dead Hono/Supabase/Postgres code: `src/app.ts`, `src/server.ts`, `src/lifecycle.ts`, `src/deps.ts` (replaced in Phase 3), `src/routes/`, `src/errors.ts`, `src/http/validation.ts`, `src/http/cursor.ts` (duplicates `domain/shared/Cursor.ts`), `scripts/migrate.ts`, `scripts/db-browse.ts`, `scripts/build-lambda.ts`, `supabase/`, `db/`, `vercel.json`, `api/index.ts`.
- [x] **1.2** Delete tests for removed code (`test/auth/supabaseAdmin`, `test/db/migrate`, `test/repo/*` Postgres, `test/helpers/db.ts`, `test/domain/summary`). Keep a list of the behaviours they covered (ETag, cursor, body limit, 412/428, cascade delete) so Phase 3 can port them.
- [x] **1.3** Remove deps: `@hono/node-server`, `@hono/vercel`, `@electric-sql/pglite*`, `supabase`. Remove scripts: `dev`, `db:*`, `supabase:*`, `migrate`, `local`.
- [x] **1.4** `npx tsc --noEmit` is clean. Commit (only when the user says so).

Phase 1 done 2026-12-11 (uncommitted): `tsc`, `eslint`, `prettier --check`, `vitest` (118 passed, 30 skipped: the remote-only `test/api` suite), `openapi:check`, `collection:check` and `legal:check` all pass. Also done in this phase:
- `src/openapi.ts` builds the spec from the new app (`src/application/App.ts`); the old route definitions moved to `src/application/contract/` so `openapi.yaml` is unchanged (one sentence about Supabase dropped).
- Supabase config, migrations and its MCP entry moved to `graveyard/supabase/`; `docker-compose.yml`, `docker/` and the CI Postgres service removed.
- `env/*.env.example` describe DynamoDB + Cognito; `npm run token` signs HS256 with `AUTH_JWT_SECRET`; `test/api` runs only against an opt-in remote server until Phase 4.
- Removed tests and what they covered: `docs/superpowers/plans/2026-12-11-serverless-phase1-removed-tests.md`.

## Phase 2: `template.yaml` becomes the deployment source

- [x] **2.1** (done 2026-12-11, uncommitted; notes below the list) Move the unused Terraform skeleton (`infra/modules/`, `infra/envs/`) to `graveyard/terraform-skeleton/` as reference for the later Terraform move. **Keep `infra/aws/guardrails.yaml`** (deployed guardrails). Move its settings into `template.yaml`:
  - `Parameters`: `Stage` (`dev`|`prod`), `AppleTeamId`, …, plus SSM paths for secrets.
  - `Globals.Function`: `PermissionsBoundary` = bootstrap `FunctionBoundaryArn` output (required by the deploy role), `Runtime: nodejs22.x`, `Architectures: [arm64]`, `MemorySize: 256`, `Timeout: 10`, no `Tracing` (2026-12-12: Lambda's default is PassThrough, and setting it makes SAM attach `AWSXrayWriteOnlyAccess`, which the bootstrap role may not), env `APP_ENV`, `DYNAMODB_TABLE: !Ref Table`, `NODE_OPTIONS: --enable-source-maps`.
  - `Metadata: BuildMethod: esbuild` per function (`Target: es2022`, `Format: esm`, `OutExtension: .js=.mjs`, `Sourcemap: true`, `External: ['@aws-sdk/*']` because the runtime already has SDK v3).
  - `Table`: `AWS::DynamoDB::Table` with the key schema from `infra/modules/dynamodb`, `BillingMode: PROVISIONED`, per-env capacity as above, `DeletionPolicy: Retain` + `UpdateReplacePolicy: Retain`, no PITR.
  - `UserPool` (Lite tier, email username, same password policy) + `UserPoolClient` (public, SRP + refresh, no secret). Add the Sign in with Apple identity provider when the iOS app needs it.
  - `HttpApi` (if the API Gateway decision stays): `AWS::Serverless::HttpApi` with the CORS block from today's template, `Auth.Authorizers.Cognito` (JWT, issuer `https://cognito-idp.${AWS::Region}.amazonaws.com/${UserPool}`, audience the client id), `DefaultAuthorizer: Cognito`, stage throttling, and an access-log group with 14-day retention.
  - Functions `TripsFunction`, `UsersFunction`, `SystemFunction` (`Auth: Authorizer: NONE` on its events), `AdminFunction` (`NONE` authorizer; it checks its own API key). Same route list as today. One `LogGroup` per function.
  - `Outputs`: API URL, UserPoolId, ClientId, Issuer, TableName.
  Done as written, with these differences (2026-12-11):
  - `Stage` allows `dev`, `staging`, `prod`. No `AppleTeamId` parameter: secrets and Apple settings go to SSM (below), and the permissions-boundary ARN is built from the account id instead of passed in.
  - **Capacity** (`Mappings.StageSettings`): dev 5/5, staging 5/5, prod 15/15, 25/25 in total. GSI1 was removed (2026-12-11): the identity-race fix (`fix/identity-provisioning-race`, plan 3.16) resolves users with a consistent `GetItem` on an owner item, so nothing reads the index. **That fix must be merged before any deploy**, because the code on `develop` still queries GSI1. `scripts/aws-guardrails.sh` alarms on the same 5/15 share it was deployed with. Table deletion protection and user-pool deletion protection are on in prod only; both are retained on stack delete everywhere.
  - **Secrets:** CloudFormation can't put `ssm-secure` values into Lambda environment variables (only a few resource properties support it), so `{{resolve:ssm:...}}` would only work for plain Strings. Instead the users and admin functions get `SECRETS_PATH=/imontour/<stage>/` and `SSMParameterReadPolicy` on that path, and **read the SecureStrings at cold start** (Phase 3 work, see 3.4). `bootstrap.yaml`'s `FunctionBoundary` now allows `ssm:GetParameter*` on `parameter/imontour/*` (AWS-managed `aws/ssm` key: free, no KMS permission needed).
  - **Access logs:** HTTP API access logging needs `logs:CreateLogDelivery` and related actions on `Resource: '*'`, which the CloudFormation execution role didn't have. Added as `ApiAccessLogDelivery` in `bootstrap.yaml`. **Re-run `scripts/aws-bootstrap.sh <env>` in all three projects before Phase 5.2** (free; it only changes IAM).
  - Handlers point at `src/handlers/{trips,users,system,admin}.ts` (Phase 3.4 layout), so `sam build` fails until Phase 3; `sam validate --lint` passes now. Each function sets `LoggingConfig.LogGroup` to its own 14-day group and logs JSON (INFO; system WARN).
  - **Security review follow-ups (2026-12-11):** each function reads only its own secrets: users `/imontour/<stage>/apple/*` and `apns/*` (names `apple/team-id`, `apple/key-id`, `apple/private-key`, `apple/client-id`, `apns/team-id`, `apns/key-id`, `apns/private-key`, `apns/topics`), admin `/imontour/<stage>/admin-api-key`. The Phase 3 loader must fetch these by name with `GetParameters` (the policies don't cover `GetParametersByPath` on the bare path), and `scripts/aws-secrets.sh` (5.1) must write exactly these names. The system function gets only `dynamodb:DescribeTable`. Users cannot write `email_verified` (native sign-in change, 2026-12-11: `AttributesRequireVerificationBeforeUpdate` is gone, so an email changed through Cognito arrives unverified), and `JwtVerifier` keeps the token's email only when `email_verified` is true (test in `test/auth/JwtVerifier.test.ts`); Phase 3.2 must keep that rule when it reads the authorizer's claims.
  - Sign in with Apple identity provider not added yet (when the iOS app moves to Cognito).
  - Phase 3 must also: bundle `config/remote-config.json` into the system function (esbuild only ships the bundle, so import the JSON instead of reading `CONFIG_FILE` from disk), and accept Cognito **access** tokens, which carry `client_id` instead of `aud` (the API Gateway authorizer checks `client_id` when `aud` is absent; `JwtVerifier` on the local path must do the same).
- [x] **2.2** (done 2026-12-11, uncommitted: bucket and role read from each project's `imontour-bootstrap` outputs; also `tags`, `s3_prefix = imontour-api`, `fail_on_empty_changeset = false`, `[<env>.logs]` stack names, and `default` build (cached, parallel) and validate (`lint`) settings. CI must override `profile` in Phase 6, since it signs in with OIDC) Add `samconfig.toml` with `[dev]`, `[staging]`, `[prod]`: stack `imontour-api-<stage>`, region `eu-north-1`, `profile = imontour-<env>`, `s3_bucket` and `role_arn` from that project's bootstrap outputs (CloudFormation can't act with an `aws login` session, so `--role-arn` is required), `capabilities = CAPABILITY_IAM`, `confirm_changeset = true` for staging and prod.
- [x] **2.3** `sam validate --lint` passes (cfn-lint) for `template.yaml` and `bootstrap.yaml`, also with `--config-env dev|staging|prod` (2026-12-11). Commit (waiting for the user's go-ahead).

## Phase 3: Replace Hono with plain Lambda handlers, and make the layers hexagonal

The Phase 1 review (2026-12-11) found the code only partly follows hexagonal architecture: dependencies point inward and DynamoDB sits behind ports, but the domain has no behaviour (rules live in Zod schemas, the DynamoDB adapter and an HTTP route), the layer names are misleading (`domain/*Service` are use cases, `application/` is the HTTP adapter), HTTP and DynamoDB terms leak into the domain, and wiring is duplicated between `App.ts` and `api/*.ts`. Phase 3 rewrites the HTTP side anyway, so it fixes the layers in the same pass. Pragmatic hexagonal, not full DDD: this API stores and versions documents the app validates, so no aggregates or value objects beyond what a rule needs.

Dependency rule: `domain` imports nothing; `application` imports only `domain`; `adapters` import `application`/`domain` plus their framework (AWS SDK, `jose`, Zod); `handlers` (composition root) import everything. Enforced by a test (3.11).

Target layout:

```
src/
  domain/                 pure: entities, rules, domain errors. No I/O, no Zod, no HTTP/DynamoDB terms
    trips/  Trip.ts (summarize, revision rule), errors
    users/  User.ts, Identity.ts
    devices/
  application/            use cases + the ports they need (driven ports live here)
    trips/  ListTrips, GetTrip, CreateTrip, ReplaceTrip, RenameTrip, DeleteTrip, TripRepository (port)
    users/  GetMe, UpdateMe, DeleteAccount (deletes data, then provider cleanup + Apple revoke via ports), UserRepository, IdentityRepository
    admin/  ExportUserData, UserExportReader (port)
    ports/  IdentityVerifier, IdentityProviderAdmin, AppleTokenRevoker, HealthCheck, RemoteConfigSource, Clock, IdGenerator
    shared/ PageRequest/Page (opaque cursor string; adapter owns its encoding)
  adapters/
    http/                 driving adapter: API Gateway events in, responses out
      event.ts  response.ts  errors.ts  body.ts  auth.ts  handler.ts
      routes/  trips.ts  me.ts  devices.ts  health.ts  config.ts  admin.ts
      contract/  schemas.ts (Zod + .openapi() metadata, moved from src/schemas)  operations.ts (OpenAPI source)
    dynamo/               driven: repositories, export reader, health check, cursor encoding
    auth/                 driven: JwtVerifier, AppleTokenRevoker, Noop/Cognito IdentityProviderAdmin
    config/               driven: FileRemoteConfigSource
  handlers/
    container.ts          one factory: buildDeps(config) → use cases; buildHttp(deps) → shared middleware
    trips.ts users.ts system.ts admin.ts   cold-start wiring: buildDeps once, export handler
```

- [ ] **3.1 Write the HTTP kit** (`adapters/http/*`) test-first. Fixtures are fake `APIGatewayProxyEventV2` events. Cover: JSON parse error → 400; wrong content type → 415; body > 1 MB → 413; zod error → 422 naming the field; unknown routeKey → 404; thrown domain errors map to today's status codes; `x-request-id` echoed (from `requestContext.requestId`).
- [ ] **3.2 Auth:** with the API Gateway authorizer, the handler only reads `event.requestContext.authorizer.jwt.claims` and resolves `userId`. For `APP_ENV=local` only, `auth.ts` falls back to verifying the bearer itself with the existing `JwtVerifier` (`AUTH_JWT_SECRET`), because `sam local` does not run JWT authorizers. Production code never takes that path. Test both paths.
- [x] **3.3** Port routes one domain at a time: trips (list/create/get/replace/rename/delete, ETag, If-Match 412/428), me, devices, health, config, admin. Port the Phase 1.2 behaviour list as handler tests with an in-memory repository.
- [x] **3.4** `src/handlers/*.ts`: build deps outside the handler (cold start only). `handler = defineRoutes({...})`.
- [x] **3.5 OpenAPI without Hono:** `operations.ts` registers every route with `@asteasolutions/zod-to-openapi` (the library `@hono/zod-openapi` uses underneath). `npm run openapi` regenerates `openapi.yaml`. **Diff must be empty** against today's file, apart from the issuer text. Keep `openapi:check`, `collection`, `collection:check` (Bruno) on the new registry.
- [x] **3.6** Add a contract test: every `routeKey` in `template.yaml` exists in `operations.ts` and in a handler's route table, and the other way round. This stops template and code drifting apart.
- [x] **3.7 Layers** (do before or with 3.3, one domain at a time): move use cases from `domain/*Service` to `application/<area>/`, ports next to the use cases that need them, implementations to `adapters/`. Split `src/auth/` into ports (`application/ports`) and adapters (`adapters/auth`).
- [x] **3.8 Rules into the domain and use cases**, with unit tests that need no AWS:
  - Revision rule: the use case compares the stored revision with `If-Match`, so a stale write is decided in one place; the DynamoDB conditional write stays only as the race guard and maps to the same domain error.
  - Trip summary (`summarize`) is computed by the domain, not called from the adapter.
  - Document limits now only in Zod (`MAX_DESTINATIONS`, schema version) become domain checks; Zod keeps shape validation at the HTTP edge.
  - Account deletion: `DeleteAccount` deletes the data, then calls `IdentityProviderAdmin` and `AppleTokenRevoker` (best effort, logged). The HTTP route only passes the Apple code through.
- [x] **3.9 No HTTP or DynamoDB terms in the domain:** "precondition required" becomes a use-case error (e.g. `RevisionRequired`) that the HTTP adapter maps to 428; `ifMatch` becomes `expectedRevision`; the cursor is an opaque string whose encoding (DynamoDB `LastEvaluatedKey`) lives in `adapters/dynamo`. `Clock` and `IdGenerator` ports replace `new Date()` / `randomUUID()` in adapters, so use cases are deterministic in tests.
  - Done in serverless/4.5 (3.7 to 3.9). Left for 3.3/3.10: device use cases (the device routes still call `DeviceRepository` and `PushSender`), the Hono app (moved to `src/adapters/hono/` until the handlers replace it) and `src/schemas/` (moves to `adapters/http/contract/`). See `docs/architecture/layering.md`.
- [x] **3.10 One composition root:** `handlers/container.ts` builds every dependency and the shared HTTP pipeline (request id, error mapping, body limit, auth) once; delete `src/application/App.ts` and `api/*.ts` duplication. Fix the drift it caused: the admin export route gets its own handler (`AdminFunction`, Phase 2), and devices are either wired to routes or `DynamoDeviceRepository` is deleted (decide with the user: the iOS push work in Task Master tag `push` may need it). Keep the Cognito wiring: `api/users.ts` already builds the `IdentityProviderAdmin` with `createIdentityProviderAdmin(config.userPoolId)` (done early in native-social-sign-in/7), so `DELETE /v1/me` deletes the Cognito user. Move that call into the container.
  - Done in serverless/4.6 (3.3 to 3.6, 3.10): route tables in `src/adapters/http/routes/`, entry points and `container.ts` in `src/handlers/`, the contract in `src/adapters/http/contract/` (openapi.yaml regenerated byte-identical, no issuer exception needed), secrets from SSM at cold start behind `SecretSource`, the remote config bundled into the system function. Devices stay wired. `api/`, `src/adapters/hono/`, `FileRemoteConfigSource`, `CONFIG_FILE`, `hono` and `@hono/zod-openapi` are gone.
- [x] **3.11 Architecture test:** a vitest test reads every import in `src/` and fails if `domain` imports anything outside `domain`, if `application` imports `adapters`/`handlers` or a framework (`@aws-sdk/*`, `jose`, `zod`), or if `adapters` import `handlers`.
- [ ] **3.12 Fix the two trip-list bugs** in `DynamoTripRepository.list` (pre-existing), test-first on DynamoDB Local (Phase 4.1 provides it; write the tests here, run them once it exists) or with a fake DynamoDB client:
  - **Pagination skips one trip per page:** it queries `Limit: limit + 1` and returns `limit`, but the cursor is DynamoDB's `LastEvaluatedKey`, which points past the extra item, so that item is never returned. Fix: query `Limit: limit` and use `LastEvaluatedKey` as is (or build the cursor from the last returned item). Test: 5 trips, page size 2 → 2 + 2 + 1, every id exactly once.
  - **Not newest-first across pages:** items come back in `sk` (trip id) order and are only sorted within the page. Fix: a sort key ordered by `updatedAt` (e.g. a GSI with `sk = TRIP#<updatedAt>#<id>` on the user partition, maintained on every write) and query it with `ScanIndexForward: false`. Check the GSI fits the free tier capacity (provisioned within 25 RCU/WCU total, see the cost rule in `CLAUDE.md`). Test: update an old trip and it comes first on page 1.
- [ ] **3.13 Fix the admin export** (`DynamoExportService`, pre-existing): it finds users with a `Scan` filtered on email and then reads each user with another table-wide `Scan` filtered on `pk`, and never follows `LastEvaluatedKey`. A scan reads at most 1 MB per call, so once the table passes 1 MB an export can silently miss the user or part of their data, and every export reads the whole table (read capacity, and the free-tier cap). Fix:
  - Read a user's data with a `Query` on `pk = USER#<id>`, following `LastEvaluatedKey` to the end.
  - Find users by email without a table scan: a GSI keyed on the normalized email of `PROFILE` items (check it fits the free-tier capacity, see the cost rule in `CLAUDE.md`), or, if a scan stays, follow every page.
  - Test (DynamoDB Local or a fake client that returns several pages): a user with more than one page of items is exported whole; two users with the same email are both found.
- [ ] **3.14 Fix account deletion leaving data behind** (`DynamoUserRepository.remove`, pre-existing): it deletes with `BatchWriteItem` 25 at a time and ignores `UnprocessedItems`, which DynamoDB returns under throttling (likely on our small provisioned capacity). Those items survive a "successful" deletion, which breaks the App Store and GDPR promise. Fix: retry `UnprocessedItems` with exponential backoff until empty, and fail the request (500, so the app retries; deletion is idempotent) if items are still left after the retries. Test with a fake client that returns unprocessed items on the first call: everything is deleted in the end, and a client that never succeeds makes `remove` throw instead of returning.
- [x] **3.15** Remove `hono` and `@hono/zod-openapi` from dependencies. `grep -r hono src test scripts` is empty. Commit (only when the user says so).
- [x] **3.16 Fix the first-sign-in race** (`DynamoIdentityRepository.resolveUserId`, pre-existing; done 2026-12-11 on `fix/identity-provisioning-race`): the transaction that creates a user had no condition, so two concurrent first requests for one `(issuer, subject)` both succeeded and made two users, and lookups went through the eventually consistent `GSI1`. Now an owner item `pk = IDENTITY#<issuer>#<subject>`, `sk = OWNER` (holding `userId`) joins the transaction with `attribute_not_exists(pk)`; the loser's transaction is cancelled whole and it returns the winner's id; lookups are a strongly consistent `GetItem` on that key. Account deletion removes the owner items; the admin export is unaffected (it reads only `USER#` partitions and `PROFILE` items). Tests in `test/infrastructure/DynamoIdentityRepository.test.ts` with an in-memory fake client (`test/helpers/fakeDynamo.ts`); move them to DynamoDB Local in 4.4. Nothing was deployed (Phase 5 not done), so no data to migrate.
  - [x] **Follow-up: drop `GSI1`** (decided 2026-12-11): no code reads it and no item writes `gsi1pk`/`gsi1sk`. Removed from `template.yaml` in PR #34, which gives its capacity to the table (dev 5/5, staging 5/5, prod 15/15).

## Phase 4: Local development

- [x] **4.1** (done 2026-12-11) `docker-compose.yml`: `amazon/dynamodb-local` (in memory, `127.0.0.1:8000`, health-checked) replaces Postgres. `scripts/dynamo-local-init.ts` (`npm run dynamo:init`) creates the table from the `Table` resource of `template.yaml` itself (`scripts/lib/tableDefinition.ts`, test-first), so keys and TTL cannot drift; the template has no GSI now, so there is none to create. It refuses non-local endpoints.
- [x] **4.2** (done 2026-12-11, differently: `sam local` dropped) Local settings are `env/local.env.example` → `.env` (`APP_ENV=local`, `DYNAMODB_TABLE`, `AWS_ENDPOINT_URL_DYNAMODB=http://127.0.0.1:8000`, dummy AWS keys, `AUTH_*`, `AUTH_JWT_SECRET`). **`env.json` and `sam local start-api` do not work with the template as it is:** SAM only overrides environment variables the template declares, and it does not declare `AWS_ENDPOINT_URL_DYNAMODB` or `AUTH_JWT_SECRET` (tried: the health check went to real AWS). Making it work needs local-only variables in `template.yaml` (deployed config, on the stop list), so it was not done. `env.json.example` was removed.
- [x] **4.3** (done 2026-12-11) npm scripts: `local` = `dynamo:up` then `scripts/local-server.ts`, a Node server that serves every `HttpApi` route of `template.yaml` with the real handlers in-process (`scripts/lib/localRoutes.ts`, `localServer.ts`, tested), so the same code runs as in Lambda; `dynamo:up|init|down`; `sam:build` (`build` stays the type-check the merge gate uses); `deploy:dev`, `deploy:prod`, `logs:dev` (not run: deploys are the owner's). `token` is unchanged. Checked by hand: health, create and list trips, `/v1/me`, 401 without a token, and `test/api` against it (45 pass; the unknown-route test expects the app's error body, but API Gateway, and so the local server, answers `{"message":"Not Found"}`: adjust it in 5.3).
- [x] **4.4** (done 2026-12-11) `test/adapters/dynamo/DynamoLocal.test.ts` runs the adapters on real DynamoDB Local with a table per run (`test/helpers/dynamoLocal.ts`), skipped with a `[dynamo-local]` message when it isn't running: concurrent first sign-ins make one user (3.16 moved here), a token is claimed once, trip revision checks, a device moves between accounts, deletion and export across more than one 25-item batch. `npm run test:local` runs the suite under `scripts/resource-lock.sh`. The 3.12–3.14 tests (pagination, export, `UnprocessedItems`) are not written here: they belong with those fixes, and can now use this helper. CI does not run DynamoDB Local yet (6.1).

## Phase 5: Deploy dev and verify

- [ ] **5.1** (code done 2026-12-12: `scripts/aws-secrets.sh` with `--dry-run`, `scripts/lib/secrets.ts` checks names against `USERS_SECRETS`/`ADMIN_SECRETS` and the all-or-none groups, `test/scripts/secrets.test.ts` fails on an unencrypted file, `secrets/README.md`; waiting for the owner's age keys, `.sops.yaml` and the values) Secrets live in the repo, encrypted: `secrets/<env>.enc.yaml` with SOPS + age (one age key for dev+staging, one for prod; private keys in the user's password manager). `scripts/aws-secrets.sh <env>` decrypts and writes them to SSM SecureString under `/imontour/<env>/…` (standard tier, AWS-managed `aws/ssm` key: free). A check fails if a file under `secrets/` is not encrypted. Nothing typed into the console.
- [x] **5.2** (done 2026-12-12) `npm run deploy:dev`. Stack `imontour-api-dev`, outputs: `ApiUrl` https://t7tass5tdd.execute-api.eu-north-1.amazonaws.com, `UserPoolId` eu-north-1_RezwDGsQ1, `UserPoolClientId` 8t9nridrlkne5ba4kmoecsf7g, `Issuer` https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_RezwDGsQ1, `TableName` imontour-dev. Before it, `scripts/aws-bootstrap.sh dev` was re-run. Three attempts failed on gaps in the execution role: the SAM transform (`cloudformation:CreateChangeSet`, #77); `Tracing` making SAM attach `AWSXrayWriteOnlyAccess` (the setting is dropped, #76); `apigateway:TagResource`/`UntagResource` on the stage (#80). Each failed create rolled back cleanly (`RetainExceptOnCreate`), and the empty `ROLLBACK_COMPLETE` stack had to be deleted before the retry. **Staging and prod need `scripts/aws-bootstrap.sh <env>` before their first deploy.**
- [ ] **5.3** (partly done 2026-12-12, by curl without a token: health 200 `no-store`; config 200 with ETag and 304 on If-None-Match; 401 `{"message":"Unauthorized"}` on `/v1/trips` and `/v1/me` with no token, a garbage token, Basic or a POST, and the trips and users functions show 0 invocations, so API Gateway rejects them; `/v1/nope` and `/nope` 404 from the gateway; admin export 404 with no key. Left: the full suite with a Cognito token, once Apple or Google sign-in is configured) Run `test/api/contract.test.ts` against the deployed URL with a real Cognito token. Users can only be created by native Apple or Google sign-in (the pre sign-up trigger rejects `admin-create-user`, and there is no password flow), so get the token by signing in from a simulator build against dev and copying its Cognito ID token. A scripted dev-only path would need its own app client and is not built. Check that 401 comes from API Gateway without a Lambda invocation.
- [x] **5.4** (done 2026-12-12 for dev, read-only: table PROVISIONED 5/5 with `lsi1` KEYS_ONLY and TTL on `expiresAt`; 6 log groups at 14 days; `$default` stage throttled 10 rps, burst 20, access logs on; 5 functions arm64, 256 MB, nodejs22.x; Cognito LITE; the $2 budget and 2 alarms on) Check cost settings with the CLI (not the console): table shows Provisioned 25/25 in total, log retention is 14 days, API throttling is set, budget alerts are on.

## Phase 6: CI and docs

- [x] **6.1** (workflows written 2026-12-12; the first CI deploy runs when the epic reaches `develop`) GitHub Actions: lint, `tsc`, vitest, `openapi:check`, `collection:check`, `sam validate --lint`, `sam build`. Deploy `develop` → dev, `staging` → staging, tag on `main` → prod, each through that project's GitHub OIDC deploy role from `bootstrap.yaml` (no long-lived keys).
- [x] **6.2** (done 2026-12-12) README: new architecture, setup (Phase 0), local loop, deploy, costs/free-tier table. Update `docs/backlog.md` (custom domain, Apple IdP, prod region split).
- [x] **6.3** (done 2026-12-12) Update `.taskmaster` tasks from this plan: `serverless/7` done; `serverless/6` deferred until the owner supplies the age keys and secrets (5.1) and a Cognito sign-in for the token test (5.3).

## Risks and open questions

1. **Auth migration:** iOS tokens currently come from Supabase. Moving to Cognito means a new sign-in flow in the app (Sign in with Apple through a Cognito identity provider) and moving existing users. Do we have users to migrate, or is this pre-launch?
2. **Is the DynamoDB 25/25 cap per project or shared?** Unknown for the new AWS experience. The 5/5/15 split is the safe assumption; check each project's Free Tier page after the first deploy and raise dev/staging if it's per project.
3. **Provisioned throughput throttles under bursts** (HTTP 400 `ProvisionedThroughputExceededException`). The SDK retries; map leftover throttling to 503 + `Retry-After`. Watch the `ThrottledRequests` metric (a free alarm).
4. **API Gateway costs money after 2027-06-08:** about $1 per million calls, well inside prod's $6 share of the $10/month total at expected traffic. The stage throttle and the $10 budget alerts catch a runaway client.
5. **Cold starts:** esbuild bundles plus no Hono should keep them under about 300 ms on arm64. Measure in 5.3 before deciding anything else.

# Serverless (SAM + API Gateway) Migration Plan

> **Superseded 2026-12-11** by [`2026-12-11-aws-terraform-migration.md`](2026-12-11-aws-terraform-migration.md): infrastructure moves to Terraform + Terragrunt, everything in code. Kept for its app-code details (Phase 3).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Read first:** `docs/aws-account-setup.md` (account layout, guardrails, bootstrap stack) and the repo `CLAUDE.md` (zero-spend rule, help level HIGH). Where they disagree with this plan, they win.

**Goal:** Deploy the API to AWS from one `template.yaml` (SAM, deployed by CloudFormation). API Gateway routes each request straight to a plain Lambda handler. No Hono, no Vercel, no Supabase, no Terraform. Stay inside AWS's free allowances wherever they fit. **Spend cap: $10 per month in total across dev, staging and prod** (decided 2026-12-11, replaces the $0.01 zero-spend rule); the $120 Free plan credit covers what isn't free until 2027-06-08.

**Architecture:** API Gateway **HTTP API** → one Lambda per domain (`trips`, `users`, `system`, `admin`). API Gateway reads `event.routeKey` (for example `GET /v1/trips/{id}`) to pick the handler, so we don't need a router. A **Cognito JWT authorizer** on the API checks tokens before Lambda runs. The domain and infrastructure layers from `f81cedc` (services, ports, Dynamo adapters) stay as they are. Only the `application/` HTTP layer is rewritten.

**Tech stack:** TypeScript, Node 22 (arm64), AWS SAM (esbuild build), DynamoDB, Cognito, zod, `@asteasolutions/zod-to-openapi` (OpenAPI without Hono), vitest, DynamoDB Local.

## State on 2026-12-11

| Item | State |
|---|---|
| AWS CLI | ✅ v2.43.4 installed (`~/.local/bin/aws`) |
| AWS account | ✅ **New AWS experience**, Free plan, $120 credits, ends 2027-06-08. Three projects (= accounts) in eu-north-1: `imontour-dev` 534918083922, `imontour-staging` 201333676512, `imontour-prod` 482089531118. CLI profiles via `aws login --profile imontour-<env>` (the default profile has no session) |
| Guardrails | ✅ `imontour-<env>-guardrails` stacks + $0.01 budgets in all three (`scripts/aws-guardrails.sh`) |
| Deploy plumbing | 🟡 `bootstrap.yaml` (CFN service role, artifacts bucket, function permissions boundary, GitHub OIDC deploy role): deployed in dev with an older role; staging/prod pending (setup doc Phase 4) |
| SAM CLI | ❌ not installed (Homebrew 7.0.11 is available) |
| Docker | ✅ 29.9.1 (needed for `sam local` and DynamoDB Local) |
| Node | ✅ 22.19.0 |
| Type check | ❌ **100 `tsc` errors**. `f81cedc` added the hexagonal layer but left the old Hono/Supabase code (`src/app.ts`, `src/routes/*`, `src/server.ts`, `src/lifecycle.ts`, `scripts/migrate.ts`, `scripts/db-browse.ts`, `supabase/`, `db/`) and ~25 tests that import deleted modules (`src/repo/*`, `src/auth/verifier.js`, …). |
| IaC | Terraform modules in `infra/` (deploy) **and** `template.yaml` (marked "local only"). These two disagree. This plan keeps SAM and deletes Terraform. |

## Free-allowance design (the reason for each setting)

| Service | What is free | Setting in `template.yaml` |
|---|---|---|
| Lambda | **Always free:** 1M requests + 400,000 GB-s per month | `Architectures: [arm64]` (about 20% cheaper per GB-s after the free tier), `MemorySize: 256` (≈1.6M s/month free), no provisioned concurrency |
| DynamoDB | **Always free:** 25 GB + **25 WCU / 25 RCU of *provisioned* capacity** (≈200M requests/month). **On-demand is not covered.** | Change `PAY_PER_REQUEST` → `PROVISIONED`. Until we know whether the free limit is per project or shared across the three projects, assume shared: **dev 5/5, staging 5/5, prod 15/15, GSI1 included** (a `TableCapacity` parameter per env). No auto-scaling above the cap. Standard table class. PITR, backups and global tables are **not free**: off everywhere. |
| Cognito | **Lite / Essentials:** 10,000 MAU free per month | `UserPoolTier: LITE`, default email sender (no SES), no SMS. Tag `app: imontour` (`UserPoolTags`), or the bootstrap deploy role denies creating it |
| API Gateway | **Not always free.** Paid from credits until 2027-06-08, then about $1 per million calls | **Decided 2026-12-11: HTTP API** (over Lambda Function URLs), inside the $10/month cap. One base URL, routing and Cognito JWT check at the edge, custom domain later. Not REST ($1.00/M vs $3.50/M). Throttle the stage (for example 50 rps, burst 100) so a runaway client can't eat the cap |
| CloudWatch | **Always free:** 5 GB of log ingestion/storage, 10 metrics, 10 alarms | `AWS::Logs::LogGroup` per function with `RetentionInDays: 14`; JSON logs at INFO level |
| SSM Parameter Store | Standard parameters are free | Apple key and admin key go here (`{{resolve:ssm:...}}`), **not** Secrets Manager ($0.40 per secret per month) |
| AWS Budgets | Free (no actions) | ✅ Done by `scripts/aws-guardrails.sh` (CloudFormation can't create budgets in eu-north-1) |
| S3 (SAM artifacts) | Pennies | ✅ Bucket from `bootstrap.yaml` with expiry; `samconfig.toml` uses its `s3_bucket`, not `resolve_s3` |

Not used: NAT Gateway, VPC Lambdas, RDS, provisioned concurrency, X-Ray active tracing in prod, Secrets Manager, custom domain with ACM + Route 53 (a hosted zone is $0.50 per month; add it at release), Lambda@Edge, StackSets, any Region other than eu-north-1.

**Plan type:** Free plan until 2027-06-08 (setup doc Phase 6 covers the upgrade decision in May 2027).

## Global constraints

- Branch from `develop` (`feature/serverless-sam`). Commit locally after each task. **Do not push** and do not open a PR until asked.
- Update the README in the same change as any script, env or layout change.
- The domain layer (`src/domain/**`) and the Dynamo adapters do not change, except where a task says so.
- The wire format and the error envelope `{ error: { code, message } }` stay byte-compatible with today's `openapi.yaml`, so the iOS app needs no change except the auth issuer.
- No IAM wildcards: use SAM policy templates (`DynamoDBCrudPolicy` / `DynamoDBReadPolicy` scoped to the table).

---

## Phase 0: Account and tooling

Accounts, logins, guardrails and bootstrap follow `docs/aws-account-setup.md` (IAM Identity Center is blocked on the new AWS experience). Left for this plan:

- [ ] **0.1 Install SAM CLI:** `brew install aws/tap/aws-sam-cli`, then `sam --version`.
- [ ] **0.2** Setup doc Phase 4 finished: `bootstrap.yaml` deployed (scoped role) in all three projects; outputs recorded.
- [ ] **0.3 Raise the spend cap from $0 to $10 per month in total (all three projects together).** API Gateway is the first thing we pay for, so the zero-spend rule changes before Phase 2:
  - `CLAUDE.md`: replace "zero spend" / "budget alerts at $0.01" with a $10/month cap in total across the three projects. Free options are still preferred; anything that pushes the forecast past $10 still needs the user's OK first.
  - `scripts/aws-guardrails.sh`: give each project its share of the $10 as its `BudgetLimit`: **dev $2, staging $2, prod $6** (prod gets most of the real traffic). Take the amount as a script argument instead of hard-coding it. Alert on actual cost (before credits) above 80% of the share and forecast above 100%. Keep one early-warning notification at the first $0.50 actual, so the first real charge is still visible. Re-run the script for dev, staging and prod (it updates the existing budgets).
  - Each project can only see its own costs (budgets can't add up across projects on the new AWS experience), so the per-project shares are what keep the total under $10. The owner login can see the combined total in AWS Settings → Billing → Cost by project.
  - Update `README.md` (guardrails section) and `docs/aws-account-setup.md` (sections 4 and 5) to match.
  - **A real cap (AWS pauses the project) needs the Paid plan, and AWS's minimum is $20 per project** (or AWS's own estimate of your spend, whichever is higher). On the Free plan, AWS charges nothing, so budgets only alert. At the Paid-plan upgrade (setup doc Phase 6, May 2027), the lowest spend limit AWS allows is $20 per project (so $60 across the three, or $20 on prod alone with dev and staging limits off), which is above the $10 total. Set $20 on each project as the worst-case stop, and keep the $2/$2/$6 budgets as the early warning that keeps us at $10.

## Phase 1: Clean baseline (make `tsc` and `vitest` green)

- [ ] **1.1** Delete the dead Hono/Supabase/Postgres code: `src/app.ts`, `src/server.ts`, `src/lifecycle.ts`, `src/deps.ts` (replaced in Phase 3), `src/routes/`, `src/errors.ts`, `src/http/validation.ts`, `src/http/cursor.ts` (duplicates `domain/shared/Cursor.ts`), `scripts/migrate.ts`, `scripts/db-browse.ts`, `scripts/build-lambda.ts`, `supabase/`, `db/`, `vercel.json`, `api/index.ts`.
- [ ] **1.2** Delete tests for removed code (`test/auth/supabaseAdmin`, `test/db/migrate`, `test/repo/*` Postgres, `test/helpers/db.ts`, `test/domain/summary`). Keep a list of the behaviours they covered (ETag, cursor, body limit, 412/428, cascade delete) so Phase 3 can port them.
- [ ] **1.3** Remove deps: `@hono/node-server`, `@hono/vercel`, `@electric-sql/pglite*`, `supabase`. Remove scripts: `dev`, `db:*`, `supabase:*`, `migrate`, `local`.
- [ ] **1.4** `npx tsc --noEmit` is clean. Commit.

## Phase 2: `template.yaml` becomes the deployment source

- [ ] **2.1** Delete `infra/` (Terraform/Terragrunt). Move its settings into `template.yaml`:
  - `Parameters`: `Stage` (`dev`|`prod`), `AppleTeamId`, …, plus SSM paths for secrets.
  - `Globals.Function`: `PermissionsBoundary` = bootstrap `FunctionBoundaryArn` output (required by the deploy role), `Runtime: nodejs22.x`, `Architectures: [arm64]`, `MemorySize: 256`, `Timeout: 10`, `Tracing: PassThrough`, env `APP_ENV`, `DYNAMODB_TABLE: !Ref Table`, `NODE_OPTIONS: --enable-source-maps`.
  - `Metadata: BuildMethod: esbuild` per function (`Target: es2022`, `Format: esm`, `OutExtension: .js=.mjs`, `Sourcemap: true`, `External: ['@aws-sdk/*']` because the runtime already has SDK v3).
  - `Table`: `AWS::DynamoDB::Table` with the key schema from `infra/modules/dynamodb`, `BillingMode: PROVISIONED`, per-env capacity as above, `DeletionPolicy: Retain` + `UpdateReplacePolicy: Retain`, no PITR.
  - `UserPool` (Lite tier, email username, same password policy) + `UserPoolClient` (public, SRP + refresh, no secret). Add the Sign in with Apple identity provider when the iOS app needs it.
  - `HttpApi` (if the API Gateway decision stays): `AWS::Serverless::HttpApi` with the CORS block from today's template, `Auth.Authorizers.Cognito` (JWT, issuer `https://cognito-idp.${AWS::Region}.amazonaws.com/${UserPool}`, audience the client id), `DefaultAuthorizer: Cognito`, stage throttling, and an access-log group with 14-day retention.
  - Functions `TripsFunction`, `UsersFunction`, `SystemFunction` (`Auth: Authorizer: NONE` on its events), `AdminFunction` (`NONE` authorizer; it checks its own API key). Same route list as today. One `LogGroup` per function.
  - `Outputs`: API URL, UserPoolId, ClientId, Issuer, TableName.
- [ ] **2.2** Add `samconfig.toml` with `[dev]`, `[staging]`, `[prod]`: stack `imontour-api-<stage>`, region `eu-north-1`, `profile = imontour-<env>`, `s3_bucket` and `role_arn` from that project's bootstrap outputs (CloudFormation can't act with an `aws login` session, so `--role-arn` is required), `capabilities = CAPABILITY_IAM`, `confirm_changeset = true` for staging and prod.
- [ ] **2.3** `sam validate --lint` passes (cfn-lint). Commit.

## Phase 3: Replace Hono with plain Lambda handlers

Target layout:

```
src/
  domain/           (unchanged)
  infrastructure/   (unchanged; + SsmConfig if needed)
  application/
    http/
      event.ts        // types: APIGatewayProxyEventV2WithJWTAuthorizer helpers
      response.ts     // json(status, body, headers), noContent(), etag helpers
      errors.ts       // DomainError → {error:{code,message}} + status; ZodError → 422
      body.ts         // parse JSON, 415 on wrong content-type, 413 above 1 MB, base64 aware
      auth.ts         // userIdFromEvent(): read jwt claims (iss, sub) → IdentityRepository.resolveUserId
      handler.ts      // defineRoutes({ 'GET /v1/trips': fn, ... }) → (event) => response, with error mapping + request id + log
    routes/
      trips.ts  me.ts  devices.ts  health.ts  config.ts  admin.ts   // pure functions (deps, event) → result
    contract/
      schemas.ts      // zod schemas (moved from src/schemas, .openapi() metadata kept)
      operations.ts   // operation registry: method, path, schemas, responses (the OpenAPI source)
  handlers/
    trips.ts users.ts system.ts admin.ts   // cold-start wiring: build deps once, export handler
```

- [ ] **3.1 Write the HTTP kit** (`application/http/*`) test-first. Fixtures are fake `APIGatewayProxyEventV2` events. Cover: JSON parse error → 400; wrong content type → 415; body > 1 MB → 413; zod error → 422 naming the field; unknown routeKey → 404; thrown domain errors map to today's status codes; `x-request-id` echoed (from `requestContext.requestId`).
- [ ] **3.2 Auth:** with the API Gateway authorizer, the handler only reads `event.requestContext.authorizer.jwt.claims` and resolves `userId`. For `APP_ENV=local` only, `auth.ts` falls back to verifying the bearer itself with the existing `JwtVerifier` (`AUTH_JWT_SECRET`), because `sam local` does not run JWT authorizers. Production code never takes that path. Test both paths.
- [ ] **3.3** Port routes one domain at a time: trips (list/create/get/replace/rename/delete, ETag, If-Match 412/428), me, devices, health, config, admin. Port the Phase 1.2 behaviour list as handler tests with an in-memory repository.
- [ ] **3.4** `src/handlers/*.ts`: build deps outside the handler (cold start only). `handler = defineRoutes({...})`.
- [ ] **3.5 OpenAPI without Hono:** `operations.ts` registers every route with `@asteasolutions/zod-to-openapi` (the library `@hono/zod-openapi` uses underneath). `npm run openapi` regenerates `openapi.yaml`. **Diff must be empty** against today's file, apart from the issuer text. Keep `openapi:check`, `collection`, `collection:check` (Bruno) on the new registry.
- [ ] **3.6** Add a contract test: every `routeKey` in `template.yaml` exists in `operations.ts` and in a handler's route table, and the other way round. This stops template and code drifting apart.
- [ ] **3.7** Remove `hono` and `@hono/zod-openapi` from dependencies. `grep -r hono src test scripts` is empty. Commit.

## Phase 4: Local development

- [ ] **4.1** `docker-compose.yml`: replace Postgres with `amazon/dynamodb-local` (port 8000) and a `scripts/dynamo-local-init.ts` that creates the table and GSI from the same definition as the template.
- [ ] **4.2** `env.json` (gitignored, from `env.json.example`) sets `AWS_ENDPOINT_URL_DYNAMODB=http://host.docker.internal:8000`, `APP_ENV=local`, `AUTH_JWT_SECRET`.
- [ ] **4.3** npm scripts: `build` = `sam build`, `local` = `docker compose up -d --wait && sam build && sam local start-api --env-vars env.json --warm-containers EAGER`, `token` (existing local signer), `deploy:dev` = `sam build && sam deploy --config-env dev`, `deploy:prod`, `logs:dev` = `sam logs --stack-name imontour-api-dev --tail`.
- [ ] **4.4** Dynamo adapter tests run against DynamoDB Local (`test/infrastructure/*`); skip with a clear message if it isn't running. Commit.

## Phase 5: Deploy dev and verify

- [ ] **5.1** Create SSM parameters (`/imontour/dev/apple/*`, `/imontour/dev/admin-api-key`) as SecureString.
- [ ] **5.2** `npm run deploy:dev`. Record outputs.
- [ ] **5.3** Run `test/api/contract.test.ts` against the deployed URL with a real Cognito token (create a test user with `aws cognito-idp admin-create-user`). Check that 401 comes from API Gateway without a Lambda invocation.
- [ ] **5.4** Check cost settings in the console: table shows Provisioned 25/25 in total, log retention is 14 days, API throttling is set, budget alerts are on.

## Phase 6: CI and docs

- [ ] **6.1** GitHub Actions: lint, `tsc`, vitest, `openapi:check`, `collection:check`, `sam validate --lint`, `sam build`. Deploy `develop` → dev, `staging` → staging, tag on `main` → prod, each through that project's GitHub OIDC deploy role from `bootstrap.yaml` (no long-lived keys).
- [ ] **6.2** README: new architecture, setup (Phase 0), local loop, deploy, costs/free-tier table. Update `docs/backlog.md` (custom domain, Apple IdP, prod region split).
- [ ] **6.3** Update `.taskmaster` tasks from this plan.

## Risks and open questions

1. **Auth migration:** iOS tokens currently come from Supabase. Moving to Cognito means a new sign-in flow in the app (Sign in with Apple through a Cognito identity provider) and moving existing users. Do we have users to migrate, or is this pre-launch?
2. **Is the DynamoDB 25/25 cap per project or shared?** Unknown for the new AWS experience. The 5/5/15 split is the safe assumption; check each project's Free Tier page after the first deploy and raise dev/staging if it's per project.
3. **Provisioned throughput throttles under bursts** (HTTP 400 `ProvisionedThroughputExceededException`). The SDK retries; map leftover throttling to 503 + `Retry-After`. Watch the `ThrottledRequests` metric (a free alarm).
4. **API Gateway costs money after 2027-06-08:** about $1 per million calls, well inside prod's $6 share of the $10/month total at expected traffic. The stage throttle and the $10 budget alerts catch a runaway client.
5. **Cold starts:** esbuild bundles plus no Hono should keep them under about 300 ms on arm64. Measure in 5.3 before deciding anything else.

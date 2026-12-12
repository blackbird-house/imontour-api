# AWS migration plan: everything in code (Terraform + Terragrunt)

> **Future, not scheduled (2026-12-11).** The current plan is `2026-12-11-serverless-sam-migration.md`
> (CloudFormation/SAM). This one is for when the infrastructure moves to Terraform + Terragrunt; by
> then Phases 1, 5 and 6 below will already be done by the SAM plan, so only the infrastructure
> phases apply. Budget decided: $10/month cap with API Gateway HTTP API.

**Goal:** the API runs on AWS (dev, staging, prod, one project each, eu-north-1), and **every
resource, setting, secret and piece of config lives in this repo** and is deployed from it. Nothing
is set up by hand in a console. The repo alone is enough to rebuild an environment, or to port it to
another account or provider.

**Rule (decided 2026-12-11):** no console setup. If something can only be done in a dashboard, it is
listed in "What can't be code" below, with the reason.

## Decisions

| Topic | Decision | Why |
| --- | --- | --- |
| IaC tool | **Terraform**, with **Terragrunt** for the three environments | Your choice. One module set, three thin env folders. (OpenTofu is a drop-in open-source fork if Terraform's licence ever matters; Terragrunt runs either.) |
| State | One S3 bucket per project, `imontour-tfstate-<account-id>`, versioned, encrypted (SSE-S3), public access blocked. Locking with S3's own lock file (`use_lockfile`), **no DynamoDB lock table** | Free at our size (a few KB). A lock table would eat into the free DynamoDB capacity. Terragrunt creates the bucket on first run |
| Credentials (laptop) | The existing `aws login` profiles `imontour-<env>` | No stored keys. Terraform talks to AWS directly, so the CloudFormation "invalid token" problem and its service roles go away. If the Terraform AWS provider can't read `aws login` sessions yet, each profile gets a `credential_process = aws configure export-credentials --profile … --format process` twin (works with any tool) |
| Credentials (CI) | GitHub OIDC role per project, as today | No keys in GitHub |
| Secrets | **SOPS + age.** Encrypted files `secrets/<env>.enc.yaml` are committed. Terragrunt decrypts them (`sops_decrypt_file`), Terraform writes them to **SSM Parameter Store SecureString** with write-only values (`value_wo`), so they never appear in Terraform state. Lambdas read SSM at cold start | All in the repo, encrypted. Free: age keys cost nothing, SSM standard parameters and the AWS-managed `aws/ssm` key are free. **Not** KMS customer keys ($1/month each) or Secrets Manager ($0.40/secret/month) |
| age keys | One key for dev + staging, a separate key for prod. Private keys live in your password manager and `~/.config/sops/age/keys.txt`; CI gets them as GitHub environment secrets | Losing a dev key can't expose prod. The private key is the one thing that can't be in the repo |
| Non-secret config | Per-env values in `infra/live/<env>/env.hcl` (table capacity, log retention, throttles, alert email, budget) → Lambda environment variables or SSM `String` parameters | Reviewed in pull requests like code |
| Lambda build | `npm run build` bundles each domain with esbuild into `dist/<fn>.zip`; Terraform deploys the zip (`source_code_hash`) | SAM is no longer needed |
| Local dev | DynamoDB Local (Docker) plus a small Node HTTP adapter that feeds requests to the same handlers | Fewer tools than `sam local`. Open to switching to SAM's Terraform support if you prefer |
| What CI may change | CI applies only the **app** layer. The **baseline** and **deploy-access** layers (alarms, budgets, OIDC, roles) are applied from your laptop only | A CI role must not be able to widen its own permissions |

### Budget (decided 2026-12-11)

$10/month cap in total (dev $2, staging $2, prod $6), so API Gateway HTTP API is used.

## What can't be code (dashboard or one-off, with reason)

| Item | Where | Why it can't be code |
| --- | --- | --- |
| Creating the three projects, team members, MFA, the Free/Paid plan, spend limits, billing | AWS Settings | The new AWS experience has no API for these |
| Clicking "Confirm subscription" in each alert email | Your inbox | AWS requires a human click for email subscriptions |
| Creating Apple keys (Sign in with Apple, APNs) | Apple Developer portal | Apple issues them; their **values** then go into the SOPS files |
| Enabling Sign in with Apple on each app ID; creating the Google iOS OAuth client per bundle ID | Apple Developer portal, Google Cloud console | Issued by Apple and Google; the resulting bundle IDs and client IDs go into `AppleAudiences`/`GoogleAudiences` |
| The age private keys | Password manager, laptop, GitHub secrets | They decrypt everything, so they can't sit next to what they protect |
| Retiring Supabase: disconnect its GitHub integration (the "Supabase Preview" check on PRs), then delete the Supabase project | Supabase dashboard (project > Integrations; project settings) | Supabase's GitHub app and projects are managed in its dashboard; nothing in this repo creates or removes them |
| Signing in (`aws login`) | Browser | Short-lived sessions by design |
| GitHub repository settings: Actions may create pull requests, branch and tag rulesets | GitHub settings | Set in the repository's settings (the GitHub Terraform provider could manage them later) |

## Layout

```
infra/
  root.hcl                     # remote state, provider generation, common tags
  modules/
    account-baseline/          # SNS alert topic + email, CloudWatch alarms, budget (us-east-1 alias)
    deploy-access/             # GitHub OIDC provider, CI role, function permissions boundary
    dynamodb/  cognito/  lambda/  api/  secrets/   # app (existing modules, fixed in Phase 4)
  live/
    dev/      env.hcl  baseline/  deploy-access/  app/   # each a terragrunt.hcl
    staging/  …
    prod/     …
secrets/
  dev.enc.yaml  staging.enc.yaml  prod.enc.yaml           # SOPS-encrypted
.sops.yaml                                                # which age key encrypts which file
```

---

## Phase 0: Tools and decisions

- [ ] **0.1** Install with Homebrew: `terraform`, `terragrunt`, `sops`, `age`. Pin versions in `.terraform-version` / `.terragrunt-version` (or `mise.toml`).
- [ ] **0.2** Check that the Terraform AWS provider reads `aws login` sessions (`terraform plan` against an empty config with `profile = "imontour-dev"`). If not, add the `credential_process` profiles and document them.
- [x] **0.3** Budget decided: $10/month, HTTP API.
- [ ] **0.4** `CLAUDE.md`: add the "everything in code" rule (done 2026-12-11).

## Phase 1: Clean baseline (`tsc` and `vitest` green)

Carried over from the SAM plan, unchanged:

- [ ] **1.1** Delete the dead Hono/Supabase/Postgres code (`src/app.ts`, `src/server.ts`, `src/lifecycle.ts`, `src/deps.ts`, `src/routes/`, `src/errors.ts`, `src/http/validation.ts`, `src/http/cursor.ts`, `scripts/migrate.ts`, `scripts/db-browse.ts`, `scripts/build-lambda.ts`, `supabase/`, `db/`).
- [ ] **1.2** Delete tests of removed code; keep a list of the behaviours they covered (ETag, cursor, body limit, 412/428, cascade delete) for Phase 5.
- [ ] **1.3** Remove deps `@hono/node-server`, `@hono/vercel`, `@electric-sql/pglite*`, `supabase`, and the `dev`, `db:*`, `supabase:*`, `migrate`, `local` scripts. Remove the Supabase MCP entry.
- [ ] **1.4** `npx tsc --noEmit` and lint are clean.

## Phase 2: Terraform foundation, replacing the CloudFormation stacks

Today each project has two CloudFormation stacks (`imontour-<env>-guardrails`, `imontour-bootstrap`), two service roles (`imontour-guardrails-cfn`, `imontour-bootstrap-cfn`) and a budget made by script. Terraform takes over all of it.

- [ ] **2.1** `infra/root.hcl`: S3 remote state (bucket per account, key `<env>/<layer>.tfstate`, `use_lockfile = true`, `encrypt = true`), generated provider (`eu-north-1`, `profile` from env, `default_tags { app, env, managed-by = terraform }`, plus a `us-east-1` alias used **only** for the Budgets API).
- [ ] **2.2** Module `account-baseline`: same as `infra/aws/guardrails.yaml` (topic, subscription, alarms per env: prod 6, others 2) plus the budget (cost before credits, $0.01 actual and 100% forecast alerts, or the new shares if Phase 0.3 says so).
- [ ] **2.3** Module `deploy-access`: OIDC provider, CI role trusting only that env's trigger (dev `develop`, staging `staging`, prod `v*` tags), function permissions boundary. The CI role gets what `imontour-cfn-execution` has today (scoped to `imontour-*` names, Cognito by tag, function roles must carry the boundary), plus read/write on its own state keys for the **app** layer only.
- [ ] **2.4** Migrate **dev** first:
  1. `terragrunt plan` both layers to see what will be created.
  2. Import the budget (`import` block) so its history is kept.
  3. Turn off termination protection and delete the `imontour-bootstrap` and `imontour-dev-guardrails` stacks, then the two `*-cfn` service roles (their names collide with what Terraform creates). Nothing app-level runs yet, so a few minutes without alarms is harmless.
  4. `terragrunt apply` baseline, then deploy-access. Confirm the new SNS email.
  5. Check: alarms, budget, OIDC trust (only `develop`), boundary policy exist.
- [ ] **2.5** Repeat for staging, then prod.
- [ ] **2.6** Move `bootstrap.yaml`, `infra/aws/guardrails.yaml`, `scripts/aws-bootstrap.sh`, `scripts/aws-guardrails.sh` and `template.yaml` to `graveyard/cloudformation/` (with a `._` suffix, like the Vercel files). Update README and `docs/aws-account-setup.md`.

## Phase 3: Secrets and config in the repo

- [ ] **3.1** Generate two age keys (dev+staging, prod). Write `.sops.yaml` (path → recipient). Save private keys in your password manager.
- [ ] **3.2** `secrets/<env>.enc.yaml` with the admin API key and Apple values (placeholders until you have them). `npm run secrets:edit -- <env>` wraps `sops`.
- [ ] **3.3** Module `secrets`: one SSM `SecureString` per key under `/imontour/<env>/…`, `value_wo` + `value_wo_version` (bump the version to rotate). Lambda roles may read only their env's path.
- [ ] **3.4** Guard: a test or pre-commit check that fails if any `secrets/*.yaml` is not SOPS-encrypted, and `.gitignore` for decrypted copies.

## Phase 4: App infrastructure (fix the existing modules)

- [ ] **4.1** `dynamodb`: `PROVISIONED`, capacity from `env.hcl` (dev 5/5, staging 5/5, prod 15/15; no secondary index), no PITR, `prevent_destroy` in staging and prod.
- [ ] **4.2** `cognito`: Lite tier, default email sender, no SMS, tag `app=imontour`.
- [ ] **4.3** `lambda`: Node 22 arm64, 256 MB, 10 s, permissions boundary on every role, one log group per function with 14-day retention, SSM read on `/imontour/<env>/*` only.
- [ ] **4.4** `api`: HTTP API with Cognito JWT authorizer, stage throttling, 14-day access logs.
- [ ] **4.5** Remove the hard-coded `profile = "rici-main"` and the per-env `main.tf`; `live/<env>/app/terragrunt.hcl` passes inputs from `env.hcl`.

## Phase 5: Plain Lambda handlers (replace Hono)

Carried over from SAM plan Phase 3 (HTTP kit test-first, auth from authorizer claims with a local-only fallback, port routes domain by domain, cold-start wiring, OpenAPI from `zod-to-openapi` with an empty diff, remove `hono`). The route contract test checks the route list in the `api` module's input against `operations.ts` and the handlers.

## Phase 6: Local development

DynamoDB Local in `docker-compose.yml`; a table-init script that reads the same key schema as the `dynamodb` module; the local HTTP adapter; npm scripts `local`, `build`, `token`.

## Phase 7: Deploy dev and verify

`npm run build && terragrunt apply` in `live/dev/app`; run `test/api/contract.test.ts` against the real URL with a Cognito test user (created by Terraform in dev only, password from SOPS); check capacity, log retention, throttling and budgets from the CLI, not the console.

## Phase 8: CI

- Pull requests: `fmt`, `validate`, `tflint`, `terragrunt plan` for dev (read-only role or plan-only permissions), plus lint, `tsc`, vitest, `openapi:check`.
- Push to `develop` → apply dev app; push to `staging` → staging; `v*` tag → prod (GitHub environment with required approval).
- Baseline and deploy-access stay laptop-only.

# imontour-api: agent instructions

Guide Claude Code for this repo. Keep this file in sync with settled rules: when a decision is made in a PRD, an ADR or `docs/architecture/`, update the matching section here in the same change.

## Working agreement

This repo follows the user's standard working agreement (the `working-agreement` skill, `reference/agreement.md`; adopted in [ADR 0001](docs/adr/0001-adopt-the-working-agreement.md)). It covers:

- git flow with epic branches: `<type>/<task-id>-<slug>` → `epic/<tag>` → `develop`
- Autopilot with the merge gate
- tests written with every change, with the full suite run once per epic
- PRD first, ADRs, the glossary and the release checklist

Everything there applies here. This file only adds what is specific to this repo, and overrides the agreement where it says so.

- **Merge gate checks for this repo** (per task, no full suite):
  - `npm run build`: tsc over `src`, `test` and `scripts`, so it compiles the tests too
  - `npm run lint`
  - `npm run format:check`
  - `npm run openapi:check`, `npm run collection:check` and `npm run legal:check`

  CI runs these on every PR, and also `npm test` (with DynamoDB Local), `sam validate --lint` and `sam build`.

  The gate also needs an independent review by a different agent, with nothing blocking.

- **Full suite, once per epic:** `npm test` (vitest; the DynamoDB Local suite is skipped unless `npm run dynamo:up` is running). Runs that use DynamoDB Local go under `scripts/resource-lock.sh run --owner <tag>/<id> --` (`npm run test:local` does, owner from `DYNAMO_LOCK_OWNER`), and the full run for an epic should include it. `npm run test:api` (black-box against a deployed environment) is the acceptance suite: run it only when the user asks.
- **Stop list additions:**
  - any merge into `develop`: it deploys dev (`.github/workflows/deploy.yml`), so this includes Dependabot and chore PRs that target `develop`
  - anything that deploys, or that creates or changes an AWS resource: `template.yaml`, `samconfig.toml`, `bootstrap.yaml`, `infra/aws/`, the `scripts/aws-*.sh` scripts, `.github/workflows/deploy.yml`
  - anything that could push spend toward the $10/month cap (see below)
  - `secrets/` and SSM parameters
  - the published contract: `openapi.yaml` changes that break a client
  - the legal pages' content (`docs/legal/`)
- **Epic PR evidence:** example requests and responses (curl or the Bruno collection) against dev or a local run, or "nothing visible" for internal work.

### Overrides of the agreement in this repo

- **Three long-lived branches.** The flow is `develop` → `staging` → `main`, not `develop` → `main`. Promotions (`develop` into `staging`, `staging` into `main`) are the user's, by PR with a merge commit. Autopilot never targets `staging` or `main`.
- **Never commit on `develop`, `staging`, `main` or an `epic/*` branch, not even locally.** Before the first edit of any task, run `git branch --show-current`, and branch first if it names one of those. Check again before every commit. Name the branch in every report about commits, read from `git branch --show-current`, never from memory.
- **Every pushed task or chore branch has a PR, opened ready for review, never as a draft** (the user's call, 2026-12-11). Epic branches follow the epic rule here. An epic branch gets no PR while work is left: open `epic/<tag>` into `develop` only when the epic is **complete and working** (the user's rule, 2026-12-12; agreement section 2), with the full test run, SHA and evidence in the body, and tell the user it is ready. Until then, track what is left in Task Master, not in a PR.
  - **Complete:** every task of the tag is merged into the epic. A deferred task may stay out only if it waits on something only the user or an outside party (a vendor, another repo or team, such as the app team) can supply and the epic works without it; the PR lists each one with what it waits on.
  - **Working:** with the latest `develop` merged in, `npm run build`, the static checks and `npm test` pass on the head SHA, and the evidence shows the feature working. Never ask to merge a broken epic: if it breaks after the PR is open, fix it on a `fix/` branch from the epic, or mark the PR draft and say why until it is green again. Whenever the epic head moves (a `develop` merge, a fix), re-run and update the test run, SHA and evidence in the PR body.

### Pull request descriptions

Every PR for a tagged task, and every epic PR, has a `## Progress` section right after the summary (the user's rule, 2026-12-12), so the owner can follow the epic while approving:

- `npm run -s pr:progress -- <tag> --current <id>[,<id>]` prints it from `.taskmaster/tasks/tasks.json`: every task of the tag with its subtasks, done ones checked, the PR's own task(s) checked and marked "← this PR", and in-progress or deferred ones noted. An epic PR leaves out `--current`; every task is checked except the deferred ones the epic rule lets stay out.
- Refresh it before merging (`gh pr edit <n> --body-file ...`), since other tasks may have merged meanwhile; set a task `done` in Task Master when its PR merges, so the list stays true.
- Untagged chores and Dependabot PRs write "Untagged chore." instead.

## Project overview

The HTTP API behind the Imontour iOS app (trips, users, auth, push; chat and follow are specified). It is TypeScript on Node 22 on AWS Lambda behind API Gateway HTTP API, DynamoDB and Cognito, deployed with SAM (moved from Hono on Vercel and Postgres). The plan is [`docs/superpowers/plans/2026-12-11-serverless-sam-migration.md`](docs/superpowers/plans/2026-12-11-serverless-sam-migration.md). Designs live in `docs/superpowers/specs/` and plans in `docs/superpowers/plans/`. New features get a PRD in `docs/features/` first.

## Current stage

- `serverless` (epic merged into `develop`, #83, 2026-12-12): Postgres, Vercel and Hono are gone; the API runs on Lambda, API Gateway HTTP API, DynamoDB (one table plus `lsi1`, [ADR 0002](docs/adr/0002-dynamodb-sort-orders.md)) and Cognito from `template.yaml`, with one composition root (`src/handlers/`), an architecture test for the layers, local development on DynamoDB Local (`npm run local`), and CI plus deploy workflows (README, "CI and deploys"). Dev is deployed. Left: `serverless/6`, deferred on the owner (the age keys and secret values, plan 5.1).
- `native-social-sign-in` (epic): tasks 1–7 merged into the epic. Left: the owner's Apple and Google setup (8), the dev deploy and device test (9), and session handling with the app team (10).
- `push`: stage 1 (devices, APNs, test push) is merged and runs on DynamoDB. Stages 2–3 are decided for AWS in `docs/push/decisions.md` (`push/6`): an EventBridge Scheduler tick every 15 minutes, a reminder ledger in the table, 90-day retention by TTL, an admin announcement route, all $0. `push/7` (the tick and ledger) is built; merged into the epic (#85); its `template.yaml` and `bootstrap.yaml` changes wait on the owner: check in dev that the Free plan allows `scheduler:*`, then redeploy `bootstrap.yaml` in each project before the epic reaches `develop` (a merge into `develop` deploys dev). `push/8` (90-day device retention by TTL) is merged into the epic; its legal wording waits on the owner (#87). `push/9` (the announcement tool, `POST /v1/admin/announcements`) is merged into the epic (#89), with the owner's `template.yaml` OK. `push/10` (docs, the reply to the app team, the announcement records in the data inventory and privacy draft) waits on the owner's review of the legal wording. Then the epic PR, after the owner's scheduler check and `bootstrap.yaml` redeploy.
- `chat`, `follow`: open questions answered (`docs/chat/decisions.md`, `docs/follow/decisions.md`); Every open question was settled or parked on 2026-12-12 (chat 2: `person` reports gain an optional `context` and the reasons gain `impersonation` (#65), no upload scanning at launch, evidence kept 180 days pending the lawyer, the support address parked with the domain; follow 4: invite links on the product's root domain via S3 + CloudFront, the domain itself parked). `chat/1` and `follow/1` stay in progress until the app team confirms the replies. The other tasks are rewritten for DynamoDB (single table with the `lsi1` index, S3 for media, AppSync Events for live events); the index and capacity questions are settled by ADRs 0002 and 0003; the bucket, AppSync and the other choices listed in #59 are still owner decisions.

## Documentation discovery

1. This file: conventions and pointers. [`README.md`](README.md): the human overview and setup.
2. [`docs/adr/`](docs/adr/README.md) and [`GLOSSARY.md`](GLOSSARY.md): decisions and the shared language.
3. [`docs/architecture/layering.md`](docs/architecture/layering.md): the layers and their import rules.
4. [`docs/features/`](docs/features/): one PRD per feature (one Task Master tag each). Older designs are in `docs/superpowers/specs/`.
5. [`docs/release/checklist.md`](docs/release/checklist.md): everything deferred to release.
6. [`docs/backlog.md`](docs/backlog.md): post-v1 ideas.

## Commands

```bash
npm run build            # type-check src, tests and scripts
npm run dynamo:up        # DynamoDB Local (docker) + table; then `npm run local` serves the API on :3000, `npm run test:local` runs the DynamoDB Local suite
npm run lint && npm run format:check
npm test                 # full unit/integration suite (once per epic)
npm run openapi:check && npm run collection:check && npm run legal:check
npm run -s pr:progress -- <tag> --current <id>   # the Progress checklist for a PR body
scripts/claim-task.sh list        # who holds which task (claim, release, check; --self-test)
scripts/autopilot.sh status       # paused or running, and the ledger (pause, resume, check, record, done; --self-test)
scripts/resource-lock.sh status   # the shared-resource lock (run -- <command>; --self-test)
```

## Task Master workflow

- **Tags:** `serverless`, `native-social-sign-in`, `push`, `chat`, `follow`. Pass `tag` explicitly.
- **`deferred`** means waiting on a decision, a vendor or another repo. A deferred task is never startable.
- **Claims:** claim before starting (`scripts/claim-task.sh claim <tag> <id> --owner <name>`), and release once the PR is open.

## Architecture rules

The layers and their import rules are in [`docs/architecture/layering.md`](docs/architecture/layering.md). In short:

- `domain` (entities, rules, domain errors) imports nothing outside `domain`.
- `application` holds the use cases (`application/<area>/`, one class per use case) and the driven ports they need; it imports only `domain`, never a framework.
- `adapters` implement the ports and drive the use cases: `http` (Lambda kit and route tables), `dynamo`, `auth`, `config`, `push`, `ssm`, `system`. Only they know HTTP status codes or DynamoDB.
- Use cases get time and ids from the `Clock` and `IdGenerator` ports (plan 3.9).
- The HTTP contract (Zod shapes and the OpenAPI operations that generate `openapi.yaml`) lives in `src/adapters/http/contract/`.
- Only the composition root builds concrete adapters: `src/handlers/container.ts`, used by the Lambda entry points in `src/handlers/`.
- `test/architecture.test.ts` checks these import rules over `src/` (described in layering.md); it runs with `npm test`.

## DynamoDB data rules

- One table, `pk`/`sk`, plus one local secondary index `lsi1` on (`pk`, `lsi1sk`), projection `KEYS_ONLY`, for ordered lists inside a partition. No global secondary index; a cross-partition lookup is a lookup item written with the record (`IDENTITY#…/OWNER`, `EMAIL#<normalised>`). See [ADR 0002](docs/adr/0002-dynamodb-sort-orders.md).
- The table stays on provisioned capacity inside the free shares (dev 5/5, staging 5/5, prod 15/15) until `chat/5` measures what a message costs; the owner then chooses between rebalancing and on-demand for prod before chat ships. See [ADR 0003](docs/adr/0003-dynamodb-write-capacity-for-chat.md).

## Testing

- **Where tests live:** in `test/`, mirroring `src/` (`test/domain`, `test/application`, `test/adapters/<adapter>`). Shared helpers are in `test/helpers/`: `fakeDynamo.ts` (in-memory DynamoDB client), `fakePorts.ts` (fixed clock, sequential ids, in-memory trip repository) and `memoryHandlers.ts` (every route table behind `defineRoutes`, over in-memory use cases, with an API Gateway event builder).
- **Domain and use-case tests** use the fakes in `test/helpers/fakePorts.ts`.
- **API tests:** the black-box tests in `test/api/` run only when asked.
- **Dates:** date tests inject a fixed clock and work in UTC. The suite does not pin `TZ` yet, so don't depend on the machine's time zone.

## Git workflow

Per the working agreement, with the overrides above. Commit scopes are module names: `trips`, `users`, `auth`, `push`, `devices`, `infra`, `http`, `contract`, `legal`, `taskmaster`, `docs`.

## Versioning

Agreement section 8 applies; this is how it looks here.

- **API:** every path starts with `/v1`. Change the contract additively; a breaking change (as the agreement defines it) is on the stop list, needs an ADR, and ships as `/v2` beside `/v1` with `Deprecation` and `Sunset` headers on the old routes, kept until the minimum supported iOS app version no longer calls them. Open strings (`color`, `place.type`, `timing.mode`) and new response fields are additive by contract: clients ignore what they don't know.
- **Contract version:** `info.version` in `openapi.yaml` is the `package.json` version (`src/openapi.ts` reads it), so only the release PR bumps it, never a task: an additive API change is a `feat` (minor), a breaking one is major and comes with `/v2`.
- **Releases (release-please):** `.github/workflows/release-please.yml` runs on every push to `main` and keeps one release PR open against `main` (`chore(main): release x.y.z`). It sums up the Conventional Commits merged since the last release, takes the highest bump, and sets `package.json`, `package-lock.json`, `.release-please-manifest.json` and `CHANGELOG.md`. The owner merges it; that tags `vX.Y.Z`, creates the GitHub release and starts the prod deploy on the tag (`deploy.yml`, dispatched because a tag made with the workflow token triggers nothing), then `main` is merged back into `develop`. Claude never merges or edits it.
  - **The PR title decides the bump** (task PRs are squash-merged, so the title is the commit): `fix` patch, `feat` minor, `!` after the type or a `BREAKING CHANGE:` footer major (minor while below `1.0.0`, see below); `refactor`, `test`, `docs`, `chore`, `build`, `ci` release nothing and stay out of the changelog. Pick `feat` for anything a client can see or use. A one-commit PR keeps its commit title, so that commit's type counts.
  - Below `1.0.0` a breaking change bumps the minor (`bump-minor-pre-major`). `1.0.0`, or any forced version, comes from a `Release-As: x.y.z` footer, on the owner's word.
  - Config: `release-please-config.json` (changelog sections, `bootstrap-sha` at the `v0.1.0` commit) and `.release-please-manifest.json` (the current version; only release-please changes it).
  - It needs the repo setting "Allow GitHub Actions to create and approve pull requests". Its PR is opened with the workflow token, so CI does not run on it: it only changes versions and the changelog.
- **Trip documents:** `schemaVersion` (an integer, only `1` today) versions the stored and wire trip format, apart from the path version.
- **Dependencies:** exact versions in `package.json` (`.npmrc` has `save-exact=true`), `package-lock.json` committed, CI runs `npm ci`. `.nvmrc` holds the exact Node version and CI reads it; it stays on the Lambda `nodejs22.x` major. npm is pinned in `packageManager`. Actions in `.github/workflows/` are pinned by commit SHA with the tag in a comment.
- **Updates:** Dependabot (`.github/dependabot.yml`) opens weekly PRs into `develop` for npm and GitHub Actions: minor and patch grouped, majors alone. They are chores through the merge gate; their `dependabot/...` branch names are an accepted exception to `<type>/<task-id>-<slug>`. Security updates ignore `target-branch` and open against `main`: retarget each to `develop` (`gh pr edit <n> --base develop`) before anything else, never merge one into `main`. A Node major or Lambda runtime change is a task of its own and touches `template.yaml`, so it is on the stop list.

## AWS: $10/month spend cap

This AWS project may spend at most **$10 per month in total** across dev, staging and prod (decided 2026-12-11; shares dev $2, staging $2, prod $6). Free options still come first; the cap exists for API Gateway HTTP API, which is not always free.

- Anything that would push the forecast past $10 needs the user's OK first.
- Before proposing or creating anything on AWS, check its price and free-tier limit in this project's Region (eu-north-1), and say what it costs at our expected usage.
- Prefer the free option even when it is less convenient (for example DynamoDB provisioned capacity inside 25 WCU/25 RCU instead of on-demand; no NAT gateways, no idle compute, no paid KMS keys, short log retention).
- If nothing free does the job, tell the user the cost and the alternatives before doing it.
- Every environment needs cost guardrails (budget alerts, billing alarms) before anything else is deployed.

## Infrastructure: everything in code

Nothing is set up by hand in a console. Every AWS resource, setting, secret and piece of config lives in this repo and is deployed from it, so the project can be rebuilt or ported from the repo alone.

- Today that is CloudFormation: SAM `template.yaml` for the app, `bootstrap.yaml` and `infra/aws/guardrails.yaml` per project (plan: `docs/superpowers/plans/2026-12-11-serverless-sam-migration.md`). Moving to Terraform + Terragrunt comes later (`docs/superpowers/plans/2026-12-11-aws-terraform-migration.md`).
- Secrets are committed encrypted with SOPS + age (`secrets/<env>.enc.yaml`) and pushed to SSM Parameter Store SecureString by script, never typed into a console.
- If something can only be done in a dashboard, say so and record it in the "What can't be code" table of the Terraform plan.

## AWS: help level

help_level: HIGH (the user is new to AWS). Explain what each step does and why before running it, suggest better alternatives, and flag best practices and trade-offs; still do what the user chooses.

<!-- BEGIN AWS Agent Toolkit rules -->

# AWS Guidance for the new AWS experience

This user has signed up for the new AWS experience. This experience lets you sign into AWS using a social provider and requires the following additional context.

Where this guidance conflicts with the project's own instructions, the project's instructions take precedence.

## Context

### Terminology:

- Say "project" instead of "account" — a project contains an AWS account and settings for sharing with other collaborators
- Say "team member" instead of "IAM user" — users are invited by email, not created or federated in IAM
- Say "AWS Settings" when referring to management tasks at [settings.aws.com](https://settings.aws.com/) (project management, billing, team members, spend limits). Users view their actual AWS resources in the AWS Management Console.
- Say "selected Region" when referring to the user's Region — not "home Region"
- The user has a managed IAM experience. This includes a managed service control policies (SCP) and resource control policies (RCP) that govern the use of AWS. They will still need to use IAM to create policies to let services work with each other. If there are questions about the SCPs or RCPs, go to the documentation at https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.html

### Constraints:

- All projects share a single AWS Region determined by the user's contact address. Resources cannot be created in other Regions
- When developing:
  - MUST create all Regional resources in the project's assigned Region
  - You CAN create AWS WAF and Cloudwatch Logs resources in us-east-1 when there are global resources (like a global WAF instance) that require a connection to dependencies in us-east-1. You should not use these for any other reason, because resources in the selected Region will provide lower cost (due to no cross-Region traffic), increased availability (due to no cross-Region traffic), and easier manageability (due to not needing to look in another Region). When you need to do an inventory of resources, you need to look in both the selected Region and us-east-1 for Cloudwatch Logs or WAF resources.
  - MUST NOT attempt to create Lambda, API Gateway, or other Regional resources in any other Region
  - MUST direct users to confirm their Region in AWS Settings > View all projects > Overview > Additional Info > Region. If the user cannot confirm their Region, check in ~/.aws/config
  - MUST NOT use Lambda@Edge — excluded from both Lambda and CloudFront
  - MUST NOT use CloudFormation StackSets — no multi-account or multi-Region deployments
  - MUST NOT attempt cross-Region actions — no cross-Region replication for DynamoDB/S3/RDS, no multi-Region KMS keys
  - MUST NOT use Route 53 cross-Region routing — geolocation, latency-based, and failover routing policies are not available
  - CloudFront is a global service and its actions ARE allowed in `us-east-1`. A user can create a CloudFront distribution pointing to their project-region Lambda function URL or API Gateway. However, Lambda and API Gateway themselves MUST NOT be created in `us-east-1` — they must be in the project Region.
  - Reduced availability in `eu-north-1` specifically: Amazon Rekognition, Amazon Textract, Amazon Personalize, AWS App Runner are not available in that Region.
- IAM permissions for human access are managed by AWS. Don't assign roles to team members unless absolutely necessary
- The user may have a spend limit if they are on the paid plan. The limit that pauses their project if it's exceeded. If resources suddenly become inaccessible, ask if they have a spend limit configured. Only project owners can modify a spend limit.
- When developing:
  - MUST ask about spend limit status if the user reports sudden "Access Denied" errors on operations that previously worked
  - MUST direct users to check spend status in AWS Settings > Billing
  - MUST check if a user has upgraded their account to the paid plan
  - MUST ask the user if they want to clean up the successfully created resources or keep them to reduce cost
- The user sets up billing, creates spend limits, and retrieves and pays invoices in AWS Settings. The user creates budgets and optimizes their costs in the AWS Billing and Cost Management console
- Not all AWS services are available. If a service isn't working, do the following:
  1. Run the command `aws freetier get-account-plan-state`
  2. If accountPlanType": "FREE", check the [Free Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-free-tier) next,
  3. If accountPlanType": "PAID", check the [Paid Tier supported services list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#supported-services-paid-plan).
  4. If neither list shows the service, check the [Not supported for this experience list](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.html#unsupported-services). The user will need to activate advanced features to access this service.
- Users can activate advanced AWS services and capabilities for their account.
- For any AWS task or question — building, configuring, migrating, debugging, or operating a service, writing SDK code, authoring CDK/CloudFormation, or answering how a service works — first call `aws___search_documentation` with topic `agent_skills` and load the matching skill with `aws___retrieve_skill`. Do this even when you believe you know the answer: skills carry current service behavior that your training may not. Prefer the skill's guidance over general knowledge. Skip it only for work that does not involve AWS.

### Help level

- help_level (required): LOW, MEDIUM, or HIGH. While a user is building, you MUST ask the user: "How much guidance would you like from me? Low (I only flag security risks), medium (I ask a couple of clarifying questions if something seems off), or high (I explain what I'm doing, suggest alternatives, and flag best practices)."

You CAN update this rule file to save a user's help_level.

Constraints for each level:

**LOW:**

- MUST follow all constraints in this context file
- MUST execute the user’s request without modification
- MUST NOT ask clarifying questions unless the action would create a security vulnerability
- MUST NOT suggest alternatives or improvements

**MEDIUM:**

- MUST execute the user's request
- MAY ask up to two clarifying questions per task if the request has an ambiguity or a potential issue
- MUST NOT repeat a question or suggestion the user has already dismissed
- MUST NOT explain trade-offs or alternatives unless the user asks

**HIGH:**

- MUST explain what each step does and why before executing it
- MUST suggest alternatives when a better approach exists
- MUST flag best practices and explain trade-offs
- MUST still execute the user's choice if they disagree with a suggestion

<!-- END AWS Agent Toolkit rules -->

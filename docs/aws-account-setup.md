# AWS account setup plan (dev, staging, prod)

Status: draft, 2026-12-11. Owner: Rici. Goal: three isolated environments on the
new AWS experience, within a $10/month spend cap in total (decided 2026-12-11; dev $2, staging $2, prod $6), with a billing login and a daily login kept
apart.

This plan sits **before** the SAM migration plan
(`docs/superpowers/plans/2026-12-11-serverless-sam-migration.md`) and changes a
few of its assumptions (see "Conflicts with the SAM plan" at the end).

---

## 1. What we found (facts this plan is built on)

Checked against AWS documentation and the live project on 2026-12-11.

| Fact | Where it comes from | What it means for us |
| --- | --- | --- |
| Your project is on the **Free plan**: $120 credits, ends **2027-06-08** (6 months) or when credits run out. No charges at all while on it. | `aws freetier get-account-plan-state` | Zero spend is guaranteed until then. The real zero-spend design work is for **after** that date. |
| A **project = one AWS account**. You can create several; all share one Region (**eu-north-1**). | AWS docs: "Create a project in AWS Settings" | Each environment gets its own project, so its own account, DynamoDB, Cognito and limits. Nothing can go to another Region. |
| **Team members** get full admin inside the projects shared with them, but **cannot see billing** (no costs, invoices, credits, spend limits). Only the **project owner** (you, the person who signed up) sees billing. | AWS docs: "Invite team members" | A "billing-only person" who is not you is not possible on this experience (see section 3). |
| The SCP docs list `iam:*Provider*` as denied, **but in practice the GitHub OIDC provider was created** in dev (stack `imontour-bootstrap`, 2026-12-11). | Live check in dev | GitHub OIDC works. Trust what the account does over the SCP docs, and test before ruling something out. |
| CloudFormation can't act with an `aws login` session ("security token included in the request is invalid"). | Found while deploying `imontour-bootstrap` | Every stack runs as a CloudFormation service role (`--role-arn`), created first. |
| CloudFormation can't create budgets in eu-north-1 and is denied in us-east-1. | Live check | Budgets are created with the Budgets API, not CloudFormation. |
| The SCP docs deny `sso:CreateInstance`, `iam:*LoginProfile*` and IAM groups (not tested; the docs were wrong about OIDC). | Same SCPs | No IAM Identity Center and no console passwords for IAM users. People sign in with AWS Builder IDs. |
| `budgets`, `ce` (Cost Explorer), `cloudwatch`, `sns` are allowed; `billing:*` is denied inside projects. | Same SCPs | Cost alerts are done with **AWS Budgets** and CloudWatch, not with "billing alerts". |
| Activating advanced features needs the **Paid plan**, can't be undone, and removes the spend-limit safety net. | AWS Free Tier FAQ, "Activate advanced features" | Not needed. Defer. |

**Needs a check once the 3 projects exist (not confirmed in the docs):** whether
Always Free limits (for example DynamoDB 25 WCU/25 RCU, Lambda 1M requests) are
counted **per project or shared across all your projects**. On standard AWS
organizations they are shared across the whole billing family. Plan as if they
are **shared** (safe side) until the Free Tier page in each project shows
otherwise.

---

## 2. Target layout

**Done 2026-12-11** (Phases 1–2): three projects, signed in with the daily (team
member) identity. Credits ($120, ending 2027-06-08) are shared by all three.

| Env | Project | Account ID | CLI profile |
| --- | --- | --- | --- |
| dev | imontour-dev | 534918083922 | `imontour-dev` |
| staging | imontour-staging | 201333676512 | `imontour-staging` |
| prod | imontour-prod | 482089531118 | `imontour-prod` |

`rici-main` / `default` are the owner identity: owner tasks only.

To sign a profile in again (after 90 days, or if it stops working): run
`aws login --profile imontour-<env>`, then in a private window sign in to AWS
Settings as the daily identity, open that project's console, open the login
link in the same window and pick that project's session.

```
You (owner Builder ID)  ──>  AWS Settings only: billing, projects, team, plan
                                     │ owns
            ┌────────────────────────┼────────────────────────┐
     project imontour.dev   project imontour.staging   project imontour.prod
     (account A, eu-north-1)   (account B)               (account C)
            ▲                        ▲                        ▲
            └──── team member: your daily Builder ID (second email) ────┘
                      CLI profiles: imontour-dev / imontour-staging / imontour-prod
```

- **Why separate projects instead of one account with three stacks:** a mistake
  in dev can never touch prod data, each env can be deleted cleanly, and
  per-env costs are visible separately. It costs nothing extra.
- **Why two logins:** the owner login can change payment details, upgrade the
  plan and delete projects. Using it every day is like using `root`. The daily
  login can build anything but can't touch money. This is AWS's own
  recommendation for the account owner.

---

## 3. The two users you asked for

### 3a. Billing login (you, as owner)

This is the Builder ID you signed up with. It is already your billing user.
Use it **only** at https://settings.aws.com for: billing, credits, invoices,
plan upgrade, spend limits, creating projects and inviting team members.

- Turn on MFA for it (Builder ID profile → Security).
- Stop using it from the CLI day to day (`rici-main` and `default` today are this
  identity; keep one owner profile for rare admin, see Phase 2).

**If you meant a different person (an accountant)** who should see billing
only: the new AWS experience has no such role. Options, in order:
1. Share invoices with them by email/PDF from AWS Settings (free, no access).
2. Later, after upgrading to Paid and activating advanced features, use IAM
   Identity Center with a `Billing` permission set. Not before release.

### 3b. Daily cross-env login (you, as team member)

A **second Builder ID** with a different email (a `+aws` alias of your email
works), invited as a team member to all three projects. It has admin inside
dev, staging and prod and cannot see or change billing.

---

## 4. Zero-spend rules for this design

While on the Free plan nothing is charged. These rules are for life after
2027-06-08, and we follow them from day one so nothing has to be redesigned.

| Need | Free choice | Avoid (costs money) |
| --- | --- | --- |
| HTTP entry point | **Lambda Function URL** + JWT check in the app (the app already verifies Cognito JWTs) | API Gateway HTTP API: only 12-month free, then about $1 per million calls |
| Database | DynamoDB **provisioned** capacity, total ≤ 25 WCU / 25 RCU across all envs (dev 5/5, staging 5/5, prod 15/15, GSIs included), ≤ 25 GB | On-demand capacity, PITR, backups, global tables |
| Auth | Cognito user pools, Essentials/Lite tier, ≤ 10,000 MAU | Plus tier, SMS MFA |
| Config/secrets | SSM Parameter Store **standard** parameters | Secrets Manager ($0.40/secret/month), customer-managed KMS keys ($1/month) |
| Logs/metrics | CloudWatch Logs with 7–14 day retention, ≤ 10 alarms per project | Detailed metrics, dashboards beyond 3, long retention |
| Deploy artifacts | S3 bucket with 30-day expiry (a few MB) | Leaving old artifacts |
| Alerts | AWS Budgets (cost budgets without actions) + SNS email | — |

Items to confirm with the pricing pages before relying on them (I'll check each
when we get to it): Budgets without actions being free, Cognito Essentials MAU
limit in eu-north-1, and the S3 artifact bucket rounding to $0.00.

---

## 5. Steps

Each step says **who** does it. "You (browser)" steps need your login and
can't be done by me.

### Phase 1: Owner hygiene (you, browser, 10 min)
1. MFA on the owner Builder ID.
2. AWS Settings → Billing: confirm Free plan, $120 credits, end date 2027-06-08.
   Put a calendar reminder on **2027-05-08** to decide on upgrading.
3. Confirm the Region of your current project (Overview → Additional info →
   Region) is eu-north-1.

### Phase 2: Projects and logins (you, browser; me, CLI)
1. Rename your current project (account 534918083922) to `imontour.dev`.
2. Create `imontour.staging` and `imontour.prod`.
3. Create the second Builder ID (alias email). Invite it from AWS Settings →
   Team to all three projects. Accept the invites.
4. I set up CLI profiles, one per project, signed in with the daily identity:
   `aws login --profile imontour-dev` (then staging, prod), each with
   region eu-north-1. Keep `rici-main` only for owner tasks.
5. I add the three profiles to `AWS_MCP_PROXY_PROFILES` in `~/.claude.json` so
   I can work in each environment.
6. I check each profile with `aws sts get-caller-identity` and record the three
   account IDs in this file.

### Phase 3: Cost guardrails in every project (me, before anything else)
**Done 2026-12-11** in dev, staging and prod; alerts go to the iCloud alert
address given to the script.

`scripts/aws-guardrails.sh <env> <alert-email>`, once per project. It creates:
- Service role `imontour-guardrails-cfn` (may only manage `imontour-*` alert
  topics and alarms), used by CloudFormation.
- Stack `imontour-<env>-guardrails` (`infra/aws/guardrails.yaml`): SNS email
  topic (confirm the email once per project) and alarms. 10 free alarm
  metrics in total across the projects: prod 6 (Lambda errors and throttles,
  table read/write above 80% of its share, table read/write throttles), dev
  and staging 2 each (Lambda errors and throttles).
- Budget `imontour-<env> spend before credits`: limit = the project's share
  of the $10/month cap (dev $2, staging $2, prod $6, updated 2026-12-11).
  Emails when the month's cost **before credits** passes $0.50, passes 80% of
  the share, or is forecast to pass the share. Counting before
  credits means it warns while the credits are still paying, unlike AWS's own
  "My Zero-Spend Budget" in dev, which counts after credits.
- Dev already has AWS's "Free plan credits usage" budget (25/50/80/100% of the
  $120 credits). It is left as is.

### Phase 4: Deploy plumbing per project (me)
1. Done 2026-12-11: `scripts/aws-bootstrap.sh <env>` deployed the scoped
   `bootstrap.yaml` to dev (updated), staging and prod (new), each with its
   own `imontour-bootstrap-cfn` service role. Each deploy role trusts only its
   own trigger: dev `develop`, staging `staging`, prod `v*` tags.
   **To do before the first app deploy:** re-run it in all three projects.
   `bootstrap.yaml` changed in the SAM plan's Phase 2.1 (function boundary may
   read SSM parameters under `/imontour/`; the CloudFormation role may set up
   API access-log delivery). IAM only, no cost. Then re-run
   `scripts/aws-guardrails.sh prod <alert-email>` once the prod table exists:
   its alarms now compare against the table's 10 RCU/WCU (was 15; GSI1 has
   the other 5).
2. Deploy from your laptop: `sam deploy --config-env dev --profile imontour-dev`.
   No keys stored anywhere; `aws login` sessions last 12 hours and renew for 90
   days.

### Phase 5: CI deploys (decide later, before release)
GitHub OIDC works (see section 1), so CI deploys use `bootstrap.yaml` as
designed, one OIDC provider and deploy role per project. No keys anywhere.

### Phase 6: Before the Free plan ends (you + me, May 2027)
- Upgrade to Paid, set a spend limit per project (minimum $20, it pauses the
  project if reached) and keep the $2/$2/$6 budgets as the early warning.
- Re-check that every env is inside Always Free limits (section 4).

---

## 6. Conflicts with the SAM plan

1. **Step 0.3** (IAM Identity Center + `aws configure sso`): blocked
   (`sso:CreateInstance` denied). Replace with Phase 2 above.
2. **"Prod in a second Region"**: not possible. Prod is a separate project in
   eu-north-1 instead.
3. **Step 6.1, GitHub OIDC deploys**: works (I wrongly said it was blocked
   earlier). Each project needs its own provider and deploy role.
4. **`AWS::Serverless::HttpApi`**: not free after the Free plan ends. Consider
   Lambda Function URLs (section 4) before building it.
5. **DynamoDB 25/25 split**: the plan's 20/20 + 5/5 per env would exceed the
   free limit with three envs if the limit is shared. Use the split in section 4.
6. When the Cognito user pool is added to `template.yaml`, tag it
   `app: imontour` (`UserPoolTags`), or the deploy role in `bootstrap.yaml`
   denies creating it.

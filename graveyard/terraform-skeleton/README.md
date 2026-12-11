# Terraform skeleton (retired 2026-12-11)

An early Terraform + Terragrunt layout for the API (DynamoDB, Cognito, API
Gateway HTTP API, Lambda). It was never applied. `template.yaml` (SAM) is the
deployment source now; these files stay as reference for the later move to
Terraform (`docs/superpowers/plans/2026-12-11-aws-terraform-migration.md`).

| Path | Was |
| --- | --- |
| `modules/` | `infra/modules/` (api-gateway, cognito, dynamodb, lambda) |
| `envs/dev/` | `infra/envs/dev/` (Terragrunt root for dev) |
| `.terraform-version` | `infra/.terraform-version` |

Where `template.yaml` differs on purpose: the table uses provisioned capacity
(free tier) instead of on-demand, point-in-time recovery is off (not free), and
the user pool uses the Lite tier.

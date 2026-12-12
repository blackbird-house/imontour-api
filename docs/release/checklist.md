# Release checklist

Everything deferred to release time. Add an item in the same change that defers it. Before the owner merges a release-please release PR, read this list, tell the user which items are open, and get a decision on each.

| Item | Why it waits | Added | Status |
|---|---|---|---|
| Fill the placeholders in the privacy policy and terms, get a lawyer's review, then run `npm run legal` | The drafts carry placeholders until the company details and data inventory are final | 2026-12-11 | open |
| Owner setup for Sign in with Apple and Google in production (app IDs, OAuth clients, audiences in `samconfig.toml` for prod) | Done for dev first in the native-social-sign-in epic | 2026-12-11 | open |
| Check the AWS budget alerts and the forecast against the $10/month cap before the first prod deploy | Prod is not deployed yet | 2026-12-11 | open |
| Make the prod deploy (Phase 6) start from release-please's output in the same workflow, or give release-please a GitHub App token: tags it creates with the workflow token do not trigger other workflows, so an `on: push: tags: v*` deploy never runs | release-please was added before CI deploys exist | 2026-12-12 | done (`serverless/7`: `release-please.yml` dispatches `deploy.yml` on the tag) |
| Owner: turn on "Allow GitHub Actions to create and approve pull requests" (Settings → Actions → General → Workflow permissions); it is off, and release-please cannot open its release PR without it | Needed before the first push to `main` after release-please was added | 2026-12-12 | open |
| Choose and buy the product domain; then set up `support@<domain>` as the published support contact (chat decision 2, shown in the app's Settings and report sheet), `api.<domain>` for the API (backlog #1), and the invite-link and `apple-app-site-association` hosting on S3 + CloudFront (follow decision 4) | Parked with the API's own domain, 2026-12-12 | 2026-12-12 | open |
| Lawyer: confirm or change the 180-day retention of report evidence, and set the process for illegal content (what is reported to authorities, to whom, how fast) (chat decision 2) | Needs the lawyer review the legal pages wait for | 2026-12-12 | open |
| Protect `v*` tags with a GitHub ruleset (who can create, move and delete them; release-please must stay allowed), and re-run `scripts/aws-bootstrap.sh prod` and `scripts/aws-guardrails.sh prod` before the first prod deploy | A `v*` tag deploys prod without a confirmation step | 2026-12-12 | open |

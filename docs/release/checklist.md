# Release checklist

Everything deferred to release time. Add an item in the same change that defers it. Before the owner merges a release-please release PR, read this list, tell the user which items are open, and get a decision on each.

| Item | Why it waits | Added | Status |
|---|---|---|---|
| Fill the placeholders in the privacy policy and terms, get a lawyer's review, then run `npm run legal` | The drafts carry placeholders until the company details and data inventory are final | 2026-12-11 | open |
| Owner setup for Sign in with Apple and Google in production (app IDs, OAuth clients, audiences in `samconfig.toml` for prod) | Done for dev first in the native-social-sign-in epic | 2026-12-11 | open |
| Check the AWS budget alerts and the forecast against the $10/month cap before the first prod deploy | Prod is not deployed yet | 2026-12-11 | open |
| Make the prod deploy (Phase 6) start from release-please's output in the same workflow, or give release-please a GitHub App token: tags it creates with the workflow token do not trigger other workflows, so an `on: push: tags: v*` deploy never runs | release-please was added before CI deploys exist | 2026-12-12 | open |
| Owner: turn on "Allow GitHub Actions to create and approve pull requests" (Settings → Actions → General → Workflow permissions); it is off, and release-please cannot open its release PR without it | Needed before the first push to `main` after release-please was added | 2026-12-12 | open |

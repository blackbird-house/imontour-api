---
status: accepted
---

# Adopt the working agreement

On 2026-12-11 we adopted the user's standard working agreement for this repo. It has three parts:
- **Git flow with epic branches:** `<type>/<task-id>-<slug>` → `epic/<tag>` → `develop`, with `staging` kept between `develop` and `main`.
- **Autopilot:** Claude merges its own task PRs into their epic once they pass a merge gate (the CI checks plus an independent review by another agent). The user merges epics, promotions and releases.
- **Tests:** written with every change, with the full suite run once per epic and its result in the epic PR.

The repo's earlier rule was that every push and PR waited for the user's go-ahead. That made the user a bottleneck on routine task PRs. The gate and the review now stand in for that wait, and the stop list in `CLAUDE.md` keeps deploys, AWS spend, secrets and the published contract with the user.

## Consequences

- `CLAUDE.md` states the rules and the repo-specific overrides: the staging branch, the stop-list additions and the merge-gate commands.
- Task PRs into an epic are squash-merged when they have several commits, and merge-committed when they have one. Epics, promotions and releases always use merge commits.

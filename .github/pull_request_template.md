## Summary

<!-- What changed and why. The squash title (several commits) or the commit itself (one commit) must be a Conventional Commit: type(scope): summary. Refs: <tag>/<id> -->

## Progress

<!-- Every task of the epic (Task Master tag) as a checklist: done ones checked, this PR's task(s) checked and marked "← this PR". Generate it with `npm run -s pr:progress -- <tag> --current <id>` (no `--current` on an epic PR), and refresh it before merging. Untagged chores and Dependabot: "Untagged chore." -->

## Evidence

<!-- What ran (compile, static checks, recorded golden/snapshot tests) and what did not (full suites run once per epic). Screenshots, sample requests, or "docs only". -->

## Merge risk

<!-- One-way or two-way door, and the blast radius. -->

## Checklist

- [ ] Compiles with tests; the static checks named in CLAUDE.md pass
- [ ] Tests added or updated in this PR, written with the change (a fix starts with a failing test)
- [ ] Affected unit, golden/snapshot and acceptance tests named under Evidence and updated
- [ ] Layer named for every touched module; no import points up or creates a cycle ([layering](../docs/architecture/layering.md))
- [ ] Interfaces live below their consumers; only the composition root builds concrete adapters
- [ ] A new outside dependency has a fake for mock mode; a provisional adapter is marked as such
- [ ] README updated if setup, commands, environments, layout, workflow or status changed
- [ ] ADR written or superseded if this settles a hard-to-reverse, surprising trade-off
- [ ] Glossary updated if a term was added or changed
- [ ] Anything deferred to release is on `docs/release/checklist.md`
- [ ] No secrets, PII in logs or events, or stop-list paths touched without the user

# Vercel (retired 2026-12-11)

The API moved to AWS (SAM). These files are kept for reference only and are
renamed with a `._` suffix so nothing picks them up: Vercel only reads
`vercel.json` at the repo root and functions under `api/`, TypeScript and
ESLint only see `.ts`/`.js` files, and Claude Code only reads `.mcp.json`.

| File | Was |
| --- | --- |
| `vercel.json._` | `vercel.json` (rewrite `/v1/*` to the function, bundle `config/**`) |
| `api-index.ts._` | `api/index.ts` (Hono app behind `@hono/vercel`) |
| `mcp-server.json._` | the `vercel` entry of `.mcp.json` |

Still in the repo until the SAM migration's Phase 1 removes it: the
`@hono/vercel` dependency in `package.json`. (`api-index.ts._` no longer
compiled when it was retired: `assertVercelConfig` was already gone from
`src/env.ts`.)

The Vercel project itself has its Git connection removed, so pushes no longer
deploy. To restore: move the files back without the suffix, put the `vercel`
entry back in `.mcp.json`, and reconnect the repository in the Vercel project
settings.

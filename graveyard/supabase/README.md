# Supabase and Postgres (retired 2026-12-11)

The API moved to AWS: DynamoDB for data, Cognito for sign-in. These files are
kept for reference only and are renamed with a `._` suffix so nothing picks
them up (the Supabase CLI only reads `supabase/config.toml`, and nothing runs
`.sql._` files; Claude Code only reads `.mcp.json`).

| File | Was |
| --- | --- |
| `config.toml._` | `supabase/config.toml` (auth providers, pushed with `npm run supabase:push`) |
| `migrations/*.sql._` | `db/migrations/*.sql` (Postgres schema: trips, users, RLS) |
| `mcp-server.json._` | the `supabase` entry of `.mcp.json` |

The Postgres code (`src/db`, `src/repo`, the old Hono app, `scripts/migrate.ts`)
was deleted, not moved: it no longer compiled. Read it in git history (commit
`b422991` or earlier).

The local `supabase/` folder (CLI link cache and git-ignored `.env` files with the
provider secrets) was moved to the macOS Trash on 2026-12-11, not committed.

The Supabase project itself (ref `epadnkmljwmsudihsqsv`) still exists in the
Supabase dashboard; nothing here deploys to it any more.

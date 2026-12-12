# Answers to the iOS app's profiles and follow request

Reply to [`docs/api/follow-requirements.md`](https://github.com/blackbird-house/imontour/blob/develop/docs/api/follow-requirements.md) in blackbird-house/imontour, 2026-12-11. Item numbers match its section 9. The reasons behind each answer are in [`docs/follow/decisions.md`](follow/decisions.md). **Nothing is in `openapi.yaml` yet**; `follow/15` pins it, so keep building against your fake and the provisional adapter (your ADR-0033).

**Short version.** Accepted almost as written. The handle lives where you proposed and chat reads it; finding a person in chat uses your `GET /v1/profiles/{handle}`. The bearer token is now a Cognito token, not a Supabase one; the `401` and `503` handling is unchanged. Invite links are served from the product's root domain, which is still to be chosen.

| # | Answer | Differs from the request? |
|---|---|---|
| 1 | One handle at your paths: `GET /v1/handles/{handle}` and `PUT /v1/me/handle`. Chat's own handle calls are not built; chat looks people up with `GET /v1/profiles/{handle}`. Your rules are accepted (3 to 30, letters, digits, `.` and `_`, case-insensitive, reserved and offensive words refused, change every 14 days, old handle held 14 days). | **Small**: `GET /v1/handles/{handle}` also returns `reason` (`taken`, `invalid`, `reserved`) when not available. Letters means ASCII `a-z`; tell us if you need accented letters |
| 2 | Yes: anyone signed in sees a private profile's counts. | No |
| 3 | Reuse chat's tickets: `POST /v1/chat/media` with `purpose: "avatar"`, then `PUT` or `DELETE /v1/me/avatar`. Photo only; you send 512 px and a thumbnail, as for chat media. `avatarUrl` is a signed URL that expires, refreshed on every profile read. | **Small**: the app makes the thumbnail, as in chat; don't cache `avatarUrl` beyond its expiry |
| 4 | Links are `https://<domain>/@{handle}` on the product's root domain; `apple-app-site-association` and a fallback page are static files there (S3 behind CloudFront), and the API moves to `api.<domain>`. The domain itself is chosen with the API's own domain, so `follow/13` still waits for it (updated 2026-12-12). | Domain still open |
| 5 | Felipe reviews reported profiles and is the published contact, through a support email (address to follow), aiming to act within 24 hours. Reports use `POST /v1/chat/reports` with `target: { type: "person", personId, context: "profile" }`; no separate target type. `context` is optional and says where the report came from; the reasons are chat's list plus a new `impersonation` (updated 2026-12-12, [#65](https://github.com/blackbird-house/imontour-api/issues/65)). | **Small**: add `context: "profile"`, and offer `impersonation` |
| 6 | Handle-prefix and display-name-word-prefix search, case- and accent-insensitive, as you proposed. Matching uses the first 4 words of a display name. | **Small**: names longer than 4 words match on their first 4 |
| 7 | Confirmed: deleting a trip removes it from every profile at once, and anyone opening it afterwards gets `404`. | No |
| 8 | Shared-trip reads serve trip `schemaVersion` 1; when a new version exists, older trips are upgraded on read. | No |

Sections 1 to 7 of the request (profile, follow, search, shared trips, avatar, invite link, report and deletion) are otherwise accepted as written.

# Answers to the iOS app's chat API proposal

Reply to [`docs/features/chat-api-proposal.md`](https://github.com/blackbird-house/imontour/blob/develop/docs/features/chat-api-proposal.md) in blackbird-house/imontour, 2026-12-11. Item numbers match its section 11. The reasons behind each answer are in [`docs/chat/decisions.md`](chat/decisions.md). **Nothing is in `openapi.yaml` yet**; `chat/15` pins it.

**Short version.** Most of the proposal stands. The API now runs on AWS, not Vercel and Supabase, so live events use AWS AppSync Events and the bearer token is a Cognito token. The handle moves to the shared profile calls, the app makes media thumbnails, and a deleted account's messages stay with the people who received them.

| # | Answer | Differs from the proposal? |
|---|---|---|
| 1 | **AppSync Events**, one channel per person, `/chat/<sub>` (the `sub` of your Cognito token), subscribed with the same token. Catch-up is REST: `GET /v1/chat/events?after=<cursor>&limit`. Replay lasts **7 days**; an older cursor gets `410 cursor_expired`, meaning reload the inbox and the open thread. Subscribe first, then catch up, and drop duplicates by id. Heartbeats are AppSync's keep-alive. | **Yes**: the transport is fixed, and `resync` is a `410` on the catch-up call, not an event |
| 2 | Felipe reviews reports and is the published contact, through `support@<domain>` (the domain is chosen with the API's own domain; show it in Settings and on the report sheet), aiming to act within 24 hours. Removed content works as you proposed (`404` on the media, `{ kind: "removed" }` with `message_updated`). Reasons are one closed list for chat and profiles: `spam`, `harassment`, `hate`, `violence`, `sexual_content`, `self_harm`, `impersonation`, `illegal`, `other`. A `person` report may carry an optional `context: "profile" \| "conversation"` (updated 2026-12-12, [#65](https://github.com/blackbird-house/imontour-api/issues/65)). No automated scanning of uploads at launch. | **Small**: `impersonation` is a new reason, and `context` is new and optional; the contact address waits for the domain |
| 3 | Messages and media are kept until unsent or the account is deleted. **A deleted account's messages stay** in the other person's conversations, from a person with `deleted: true` and no handle, name or avatar; show "this person deleted their account". Their reactions and read positions are removed. | **Yes**: the person gains `deleted: true` |
| 4 | One handle, shared with follow: `GET /v1/handles/{handle}` → `{ available, reason? }` and `PUT /v1/me/handle`, with the rules in [the follow answers](ios-follow-answers.md). Find a person with `GET /v1/profiles/{handle}` (exact). `GET /v1/chat/me` returns the handle but `PATCH /v1/chat/me` only changes `settings`. | **Yes**: `GET /v1/chat/availability` and `GET /v1/chat/handles/{handle}` are not built |
| 5 | A stranger can send **1 message** before acceptance; a second answers `403 request_pending`. With `whoCanMessage: "nobody_new"`, starting a new conversation answers `403 messaging_not_allowed`; existing ones carry on. | **Yes**: two new error codes |
| 6 | Full lists: `reactions: [ { emoji, personIds } ]`. | No |
| 7 | Removal with `message_removed`. The `unsent` field is dropped. | **Yes**: no `unsent` field |
| 8 | Photo: JPEG or HEIC, 10 MB, long edge 2,048 px. Video: MP4 or MOV, 100 MB, 60 s. 20 uploads an hour. **The app makes the thumbnail** (JPEG, 512 px long edge, 200 KB) and the `placeholder`: the ticket returns a second signed URL for the thumbnail, and `complete` takes `placeholder`. The server checks both against the limits. | **Yes**: thumbnails and placeholders come from the app |
| 9 | 256 KB snapshot cap; trip `schemaVersion` 1 only. | No |
| 10 | One conversation per pair. Both people starting at once get `200` and the same conversation. | No |
| 11 | Not in v1: `settings` is `readReceipts` and `whoCanMessage` only. Mute and previews come with chat push. | No |

## Also

- **Devices:** one registry, `PUT` and `DELETE /v1/me/devices/{installId}` as sent for push (your ADR-0025). The proposal's `/v1/devices/{deviceId}` is not built.
- **Avatar:** chat no longer depends on `/v1/me` having one. Follow adds an avatar upload through the same media tickets with `purpose: "avatar"` (see the follow answers).
- **Rate limits** (section 10): numbers come with `chat/12`; the app's `429` with `Retry-After` handling stands.

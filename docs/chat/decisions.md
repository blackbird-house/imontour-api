# Chat: decisions

Answers to section 11 of the app's chat API proposal, [`docs/features/chat-api-proposal.md`](https://github.com/blackbird-house/imontour/blob/develop/docs/features/chat-api-proposal.md) in blackbird-house/imontour. Decided 2026-12-11 (Task Master `chat/1`). The reply to the app team, listing every place the API differs from the proposal, is [`docs/ios-chat-answers.md`](../ios-chat-answers.md).

Each decision gives the reason and the option we rejected. **Owner** marks a decision or a follow-up that needs a person, not code.

The proposal was written for the old Vercel and Supabase stack. The API now runs on AWS (Lambda, API Gateway HTTP API, DynamoDB, Cognito, in eu-north-1, see the [serverless migration plan](../superpowers/plans/2026-12-11-serverless-sam-migration.md)) under a $10 a month spend cap, which shaped decisions 1, 2 and 8.

## 1. Live-event transport and replay

**Decision: AWS AppSync Events for the live stream, and our own event log in DynamoDB for replay.**

- The API publishes each event to one channel per person, `/chat/<sub>`, where `<sub>` is the `sub` claim of that person's Cognito token. Only the API publishes (IAM auth on publish); the app only subscribes, with the same Cognito token it sends to the API. A subscribe handler on the channel namespace allows a person to subscribe only to the channel named by their own token's `sub`.
- Every event is also written to the person's event log in DynamoDB with a cursor that increases per person, and expires after **7 days** (DynamoDB TTL, which is free).
- Catch-up is a REST call: `GET /v1/chat/events?after=<cursor>&limit` returns the events after the cursor in order. A cursor older than the log answers `410 cursor_expired`, and the app then reloads the inbox and the open thread (the proposal's `resync`). On reconnect the app subscribes first, then catches up from its last cursor, and drops duplicates by id, as the proposal already expects (delivery is at least once).
- Heartbeats are AppSync's own keep-alive messages.

**Why.** It needs nothing running between messages, AppSync checks the Cognito token itself, and it is the cheapest managed option: $1.00 per million event operations and $0.08 per million connection-minutes. At 500 people with the app open 30 minutes a day, that is about 450,000 connection-minutes and a few hundred thousand events a month: **about $0.50 a month at most**. Keeping replay in our own table means the stream only has to be good while the app is open, which is what the proposal asks for. 7 days covers a phone left in a drawer over a week, well above the proposal's minimum of 24 hours.

**Rejected.** API Gateway WebSocket API: similar price, but we would run the connections ourselves (a connections table, Lambdas for connect and disconnect, posting to each connection). Server-sent events: needs a long-lived server, which is idle compute we don't have. Polling: simplest, but every open app calls the API every few seconds, which uses up the HTTP API's request allowance fast.

**Check before building `chat/11`:** that AppSync Events is offered in eu-north-1 and on our plan, and the exact price there. Each event also costs DynamoDB writes (the message, plus an event for each of the two people), which come out of the 25 WCU free capacity the whole table shares; size this in `chat/2`.

## 2. Moderation and legal duties

**Decision: the owner (Felipe) reviews reports and is the published contact, through a support email address, with a target of acting within 24 hours.** Reports are read and acted on through the admin API (the `AdminFunction`, behind the admin API key): list reports, remove a message or media item, suspend an account. Removed content follows the proposal: the media answers `404`, the message becomes `{ kind: "removed" }` with a `message_updated` event.

**Why.** It costs nothing and is enough for App Review Guideline 1.2 (report, block, a published contact, timely action) at launch size.

**Rejected.** A moderation vendor: costs money and a contract before there are users to moderate.

**Settled 2026-12-12 (the owner, `chat/1`):**

- **Reports.** `POST /v1/chat/reports` takes `target: { type: "message", conversationId, messageId }` or `target: { type: "person", personId }`. A `person` report covers both the person's messages and their public profile (handle, bio, avatar; [follow decision 5](../follow/decisions.md#5-moderation-and-legal-duties)). A `person` target may carry an optional `context: "profile" | "conversation"`, which says where the report was sent from, so moderation knows whether to look at the profile or the conversations first. It does not change who may report or what is kept as evidence; left out, it is unknown. `context` on a `message` target answers `422`. Asked by the app in [#65](https://github.com/blackbird-house/imontour-api/issues/65).
- **Reasons, one closed list for chat and profiles:** `spam`, `harassment`, `hate`, `violence`, `sexual_content`, `self_harm`, `impersonation`, `illegal`, `other`. `impersonation` is new; it is for a profile or account pretending to be someone else, which the owner already reviews (follow decision 5).
- **The support contact is parked until the product's domain exists:** `support@<domain>`, set up together with the API's own domain and the invite-link domain ([follow decision 4](../follow/decisions.md#4-invite-link-domain)). It is on the [release checklist](../release/checklist.md). The app shows it in Settings and on the report sheet.
- **No automated scanning of uploads at launch.** Moderation relies on reports and the owner's review within 24 hours. Uploads are accepted only as the photo and video types in decision 8, and are shown only inside the app to the other person in a conversation, or to people allowed to see a profile.
  - **Why.** $0 and nothing to set up or run.
  - **Accepted risk.** Known illegal images are found only when someone reports them. This is weaker for App Review and EU law than hash matching, and is to be revisited when there are real users ([backlog](../backlog.md)).
  - **Rejected.** Hash matching against known illegal images (Microsoft PhotoDNA: free for qualifying services, but an application, weeks of waiting, and a frame-sampling step for video). Malware scanning (GuardDuty Malware Protection for S3: priced per GB and per object, against the $10 cap).
- **Evidence is kept 180 days after the report is closed** (provisional; the lawyer confirms or changes the number before release), then deleted by DynamoDB TTL and an S3 lifecycle rule on the evidence copies. Unsending or deleting an account does not delete evidence attached to an open report.
- **Illegal content:** the owner removes it at once (the media answers `404`, the message becomes `{ kind: "removed" }`), suspends the account where it fits, keeps the evidence, and reports it to the authorities as the lawyer advises. What must be reported, to whom and how fast is for the lawyer review the legal pages are already waiting for ([`docs/legal`](../legal/README.md)).

## 3. Retention and account deletion

**Decision.**

- **Retention:** messages and media are kept until the sender unsends them or an account is deleted. No automatic expiry.
- **Deleting an account keeps the messages they sent for the people who received them.** The person's handle, name and avatar are removed; their messages stay in the other person's conversations, shown as from a deleted account (`deleted: true` on the person, no handle or name). Their reactions, read positions, settings, blocks and device records are deleted. A conversation is deleted outright once both people in it have deleted their accounts.
- **Export:** the operator export (`POST /v1/admin/export`, how a person's data request is answered today) gains their conversations, the messages they sent and received, and their media (`chat/13`).

**Why.** Recipients keep their own conversation history, as in most messaging apps. No expiry matches what people expect from chat and keeps the rules simple.

**Rejected.** Deleting everything the person sent from every conversation: cleaner under GDPR, but it takes the other person's history away. Expiring media after a set time: saves storage, at the cost of photos disappearing from conversations.

**What this commits us to (Owner):**

- The privacy policy must name the legal basis for keeping a deleted person's messages: the recipients' legitimate interest in their own conversation history. Added to the open items in [`docs/legal`](../legal/README.md) for the lawyer review.
- Media is stored with no expiry, so S3 storage grows slowly (about $0.023 per GB-month once the free tier ends). `chat/8` adds an S3 storage budget alert so this shows up long before it threatens the $10 cap.

## 4. Handle rules

Decided once for chat and follow in [`docs/follow/decisions.md`](../follow/decisions.md#1-the-handles-home-and-its-rules): one handle, claimed at `PUT /v1/me/handle`, checked at `GET /v1/handles/{handle}`. Chat reads the same value. Not decided again here.

## 5. Request limits

**Decision: a stranger can send 1 message before the other person accepts the request.** A second send before acceptance answers `403 request_pending`. **`whoCanMessage: "nobody_new"` refuses new conversations:** starting a conversation with such a person, when none exists yet, answers `403 messaging_not_allowed`, so the sender is told. Existing conversations are not affected.

**Why.** One message is enough to say who you are, and it limits spam to one message per stranger. Telling the sender is honest about a setting the person chose openly.

**Rejected.** 3 messages before acceptance: more room for spam. Making `nobody_new` silent, like a block: blocks stay silent because a block is personal, but a public setting does not need hiding.

## 6. Reactions shape

**Decision: full lists,** `reactions: [ { emoji, personIds: [..] } ]`, as in the proposal.

**Why.** A conversation has two people, so the lists are at most two ids long, and the app learns who reacted without another call.

**Rejected.** Counts plus mine: saves nothing at this size.

## 7. Unsend

**Decision: removal.** Unsend deletes the message and its reactions and sends `message_removed`. The `unsent` field in the proposal's `Message` is dropped. If the message was reported, a copy is kept with the report as evidence (decision 2).

**Why.** The app prefers it, and it is what people expect from "unsend".

**Rejected.** A tombstone (`unsent: true`): keeps a trace the sender wanted gone.

## 8. Media limits

**Decision.**

| | Content types | Max bytes | Other |
|---|---|---|---|
| Photo | `image/jpeg`, `image/heic` | 10 MB | long edge at most 2,048 px |
| Video | `video/mp4`, `video/quicktime` | 100 MB | at most 60 s |
| Thumbnail | `image/jpeg` | 200 KB | long edge at most 512 px |

- **The app makes the thumbnail and the placeholder.** The upload ticket returns a second signed URL for the thumbnail; `complete` takes the `placeholder` string. The server checks the content type, size, dimensions and duration it is told against the uploaded objects, and refuses what is over the limits.
- 20 uploads per person per hour (`429` with `Retry-After`).
- Upload and download URLs are signed S3 URLs that expire, as in the proposal.

**Why.** Making video thumbnails on Lambda needs an ffmpeg layer: slow, and more Lambda time than everything else together. The app already re-encodes video, so a poster frame costs it almost nothing.

**Rejected.** Server-made thumbnails, as the proposal suggested.

## 9. Trip snapshot

**Decision: 256 KB cap** (`413 snapshot_too_large`), and only trip `schemaVersion` **1** is accepted (`422 snapshot_invalid` for others), as proposed.

**Why.** 256 KB stays well under DynamoDB's 400 KB item limit, and version 1 is the only trip format that exists. A new version gets added here when the trip format changes.

## 10. Starting a conversation at the same moment

**Decision: one conversation per pair of people, whoever starts it.** The conversation id is derived from the two person ids (sorted), and the conversation is created with a conditional write. If both people start one at the same moment, one write creates it and the other finds it; both get `200` with the same conversation.

**Why.** It is the same guard that fixed the duplicate users on first sign-in ([#35](https://github.com/blackbird-house/imontour-api/pull/35)), and it needs no lock.

**Rejected.** A random id plus a lookup: needs an index and can still create two conversations in a race.

## 11. Mute and preview settings

**Decision: not in v1.** `settings` has only `readReceipts` and `whoCanMessage`. Mute and `notificationPreviews` arrive with chat push notifications (`chat/14`, deferred).

**Why.** The app's first version has no mute, and it ignores unknown fields, so adding them later breaks nothing.

## Device registry

**Decision: one device registry,** at `PUT` and `DELETE /v1/me/devices/{installId}`, as already sent to the app for push (the app's ADR-0025). The proposal's `PUT/DELETE /v1/devices/{deviceId}` is not built. Chat push (`chat/14`) uses the same records.

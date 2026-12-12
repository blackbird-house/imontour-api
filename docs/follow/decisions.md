# Profiles and follow: decisions

Answers to the app's request [`docs/api/follow-requirements.md`](https://github.com/blackbird-house/imontour/blob/develop/docs/api/follow-requirements.md) in blackbird-house/imontour (the app's decisions are its ADR-0029). Decided 2026-12-11 (Task Master `follow/1`). Question numbers match section 9 of their request. The reply to the app team, listing every place the API differs from the request, is [`docs/ios-follow-answers.md`](../ios-follow-answers.md).

Each decision gives the reason and the option we rejected. **Owner** marks a decision or a follow-up that needs a person, not code.

## 1. The handle's home and its rules

**Decision: one handle for chat and follow, at the app's proposed paths.**

- `GET /v1/handles/{handle}` → `200 { available, reason? }`, with `reason` one of `taken`, `invalid` or `reserved` when `available` is `false` (the `reason` comes from the chat proposal's availability call). Rate limited.
- `PUT /v1/me/handle` `{ handle }` claims or changes it: `409 handle_taken`, `422 handle_invalid` (the message says which rule), `429 handle_changed_too_soon` with `Retry-After`.
- `GET /v1/me` and chat's `GET /v1/chat/me` both return the same `handle`. Chat's own handle calls (`PATCH /v1/chat/me` setting a handle, `GET /v1/chat/availability`) are not built.
- **Finding a person by handle** for chat is `GET /v1/profiles/{handle}` (exact match only), so chat's `GET /v1/chat/handles/{handle}` is not built either. A blocked person is `404` there, as both proposals ask.

**Rules, as the app proposed:**

- 3 to 30 characters of letters `a-z`, digits and `.` and `_`.
- Unique case-insensitively; stored and shown as the person typed it.
- Reserved words (such as `admin`, `support`, `imontour`, `help`) and offensive words are refused as `reserved`. The lists live in the repo.
- Changeable at most every 14 days. The old handle is held for 14 days, so nobody else can claim it straight away.

**Why.** The app's `develop` already calls these paths, and one claim and one check serve whichever of Messages or Profile is opened first. This also answers question 4 of [`chat/1`](../chat/decisions.md#4-handle-rules).

**Rejected.** Chat's `/v1/chat/...` calls as the single home: a profile is not a chat feature. Handles that can never change: people would be stuck with typos.

## 2. A private profile's counts

**Decision: anyone signed in sees a private profile's `followerCount` and `followingCount`.** Only the lists and the shared trips are hidden from non-followers (`403 profile_private`).

**Why.** It is what the app assumed and what its PRD shows.

**Rejected.** Hiding the counts too.

## 3. Avatar upload

**Decision: reuse chat's media tickets with a purpose.** `POST /v1/chat/media` takes `purpose: "message" | "avatar"` (default `message`). An avatar is a photo only, with the photo limits from [chat decision 8](../chat/decisions.md#8-media-limits); the app sends 512 px and the thumbnail rules apply. `PUT /v1/me/avatar` `{ mediaId }` sets it and `DELETE /v1/me/avatar` clears it. `avatarUrl` is a signed URL anyone allowed to see the profile can read, refreshed on each profile read.

**Why.** One upload path, one set of checks, one place to scan uploads once scanning exists.

**Rejected.** A dedicated avatar upload: a second copy of the same code.

## 4. Invite-link domain

**Decision (2026-12-12): invite links live on the product's root domain, served as static files from S3 behind CloudFront.** The domain itself is still open (Owner) and is chosen and bought together with the API's own domain ([backlog #1](../backlog.md)), before the first TestFlight build.

- Links are `https://<domain>/@{handle}`. The API moves to `api.<domain>`, and the support address is `support@<domain>` ([chat decision 2](../chat/decisions.md#2-moderation-and-legal-duties)).
- `/.well-known/apple-app-site-association` and a small fallback page for `/@{handle}` (open in the app, or get it from the App Store) are static files in an S3 bucket behind CloudFront, deployed with the infrastructure. The fallback page does not look the handle up, so it shows nothing about the person.
- Only the app's `follow/13` waits for the domain; it can follow the rest.

**Why.** Short links on the domain people know, which keep working when the API is down or moves. At our traffic, S3 and CloudFront stay inside the free tier, so nothing is added against the $10 cap; check this when it is built.

**Rejected.** The API serving the file and the links on its own domain, as it does `/privacy` and `/terms`: nothing new to run, but the links would read `api.<domain>/@handle`, and opening one would depend on the API being up.

## 5. Moderation and legal duties

**Decision: the same as chat,** see [chat decision 2](../chat/decisions.md#2-moderation-and-legal-duties): the owner (Felipe) reviews reported profiles, bios and avatars, is the published contact through a support email, and aims to act within 24 hours. Reports use chat's `POST /v1/chat/reports` with `target: { type: "person", personId, context: "profile" }`, which covers a profile's handle, bio and avatar. `context` is optional and only says where the report came from; the reasons are chat's closed list, which gains `impersonation` (settled 2026-12-12 in answer to [#65](https://github.com/blackbird-house/imontour-api/issues/65); details in [chat decision 2](../chat/decisions.md#2-moderation-and-legal-duties)). Handle reservation and impersonation review are done by the owner through the admin API.

## 6. Search

**Decision: handle prefixes and display-name word prefixes, case- and accent-insensitive, as the app proposed.**

How it stays cheap: when a profile's handle or display name changes, the API writes one search item per word (the handle, and up to 4 words of the display name), normalised to lower case without accents, keyed by the word's first 3 characters. A search is one DynamoDB `Query` on the first 3 characters of `q`, filtered to words that start with `q`. The caller, blocked people and duplicates are removed before a page is returned. `q` shorter than 3 characters is `422 query_too_short`, which is also why the key is 3 characters.

**Why.** At our size it costs a few writes per profile change and one read per search, all inside the free capacity, and it needs no search service and no secondary index (we dropped `GSI1` in [#34](https://github.com/blackbird-house/imontour-api/pull/34)).

**Rejected.** Handle-only search at first: finds fewer people for little saving. A search service (OpenSearch): far over the spend cap.

## 7. A shared trip that is deleted

**Decision: confirmed.** Deleting a trip removes it from every profile at once. A follower who opens it afterwards, including one already viewing it, gets `404`.

## 8. Trip document version

**Decision: shared-trip reads serve trip `schemaVersion` 1,** the only version that exists. When a new version is added, older stored trips are upgraded on read, so every reader gets the current version.

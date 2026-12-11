# Answers to the iOS app's push request, stages 2 and 3

Reply to sections 2 to 4 of [`docs/api/push-requirements.md`](https://github.com/blackbird-house/imontour/blob/develop/docs/api/push-requirements.md) in blackbird-house/imontour, 2026-12-11. Stage 1 (the two device endpoints, the APNs sender and the test push) is already in `openapi.yaml`. The reasons behind each answer are in [`docs/push/decisions.md`](push/decisions.md). **Nothing in the contract changes for stages 2 and 3**: reminders and announcements arrive as pushes, and the announcement tool is internal.

**Short version.** Your reminder rules are accepted as written. The server checks every 15 minutes for due reminders, so a 09:00 reminder usually lands by about 09:15 local time (later only on an unusually busy morning). One change, and it is optional: please also send the trip revision your local schedule was built from, so the "skip a fresh local schedule" rule needs no clock comparison. The bearer token is now a Cognito token, not a Supabase one; the `401` and `503` handling is unchanged.

## Your questions (section 4)

| Question | Answer | Differs from the request? |
|---|---|---|
| All anchored future trips, or only the last-opened one? | All of them, as you proposed. | No |
| Which trip field to compare with `localRemindersSyncedAt`? | The trip's `revision`, the one you get as the `ETag`. Please add `localReminderTripRevision` (integer) to `preferences`, set to the revision the local schedule was built from. We skip the (device, trip) pair when `localReminderTripId` and `localReminderTripRevision` both match the trip. Until you send it, we compare `updatedAt` with `localRemindersSyncedAt` as you proposed. | **Small**: one new optional preference; `preferences` already accepts it, so no endpoint change |
| Time-zone drift between launches? | Acceptable. When you send a new `timeZone`, pending reminders move to it within 15 minutes. | No |
| One install id moved between accounts on a shared iPad? | Fine. When the record moves, the previous account's pending reminders for that install are dropped, and the device never receives the previous account's trips. | No |

## What the server does (section 2)

| # | Item | Answer | Differs? |
|---|---|---|---|
| 2.2 | Dead tokens, the 20-device cap, 90 days | Dead tokens and the cap are live since stage 1. A device not updated for 90 days is removed, usually within a few days after that. Any `PUT` resets the clock, and you send one at most hourly while the app is used. | **Small**: "within a few days after 90 days", not on the day |
| 2.3 | Trip reminders | As written: trip starts at 09:00 local, `tripStartLeadDays` before the first day (none when 0); leaving soon at 18:00 local the evening before each transition day; never in the past; skipped when more than 3 hours late. Each (device, trip, destination, kind, date) shows once on the phone: the ledger sends it once, and in the rare case a crash makes us send it again, it reuses the same `apns-collapse-id`, so it replaces the first. Editing or deleting a trip moves or cancels its pending reminders within 15 minutes. | **Small**: up to 15 minutes after the hour; "a few hours late" is 3 hours, and `apns-expiration` is 3 hours after the due time |
| 2.4 | Announcements | An internal admin route behind a service key, with your filters (platform, minimum `appVersion`, locale) and now-or-later sending. At most one announcement per environment per day. Literal `title` and `body` in the device's locale, English otherwise, `kind: "announcement"`, no ids. | No |
| 2.5 | Account deletion | Already removes the devices (stage 1). It now also removes the account's reminders and announcement list entries. | No |

## What we need from you

1. **Confirm "transition day".** We take it to be the start day of each destination after the first: the reminder goes at 18:00 the evening before. Tell us if your local reminders use a different rule, so the two match.
2. **The localization key list and argument order** for trip reminders. Until we have it, we build against this proposal and mark it provisional:
   - `PUSH_TRIP_START_TITLE` and `PUSH_TRIP_START_BODY`, args `[leadDays, destinationName]`;
   - `PUSH_LEAVING_SOON_TITLE` and `PUSH_LEAVING_SOON_BODY`, args `[fromDestinationName, toDestinationName]`.
3. **Optionally, `localReminderTripRevision`** in `preferences`, as above.

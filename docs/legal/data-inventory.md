# Data inventory (what the backend stores)

Source of truth for the privacy policy and the App Store privacy labels. Written 2026-10-27 from the code and migrations, updated 2026-12-11 for the move to AWS (DynamoDB, Cognito, Lambda) and 2026-12-12 for push reminders, device retention and announcements; the iOS app may collect more on the device (analytics, crash reports), which this file does not cover. Update it in the same change as any schema or logging change.

## What we store

| Data | Where | Why | Linked to the user | Deleted by |
|---|---|---|---|---|
| Email address | user profile item (`email`), copied from the sign-in token at first sign-in; also held by the Cognito user pool | Informational; identifies the account | Yes | `DELETE /v1/me` |
| Display name | user profile item (`displayName`), set by the user (max 100 chars) | Shown in the app | Yes | `DELETE /v1/me` |
| Locale | user profile item (`locale`) | Language of the app | Yes | `DELETE /v1/me` |
| Internal user id, sign-in provider and provider subject | user id, identity items and identity owner items (issuer, subject) | Maps a sign-in (Apple, Google) to the account | Yes | `DELETE /v1/me` |
| Push device record: APNs device token and environment, platform, app version, locale, time zone, last active time, notification choices (reminders on or off, lead time, announcements) | device items, plus one item per install naming its owner | Sending the notifications the user allowed (trip reminders, announcements) | Yes | `DELETE /v1/me`, `DELETE /v1/me/devices/{installId}`, signing out or turning notifications off in the app; DynamoDB TTL 90 days after the app last registered the device (it registers while it is used; TTL deletes within a few days of that, and the API treats the device as gone meanwhile) |
| Trip reminder records: install id, trip id, destination id, the destination's name as the user typed it, reminder kind, local date, due time and whether it was sent; plus an hourly index item (user id, reminder id, due time) and a "recompute this user's reminders" item (user id) | reminder items in the user's partition (`REMINDER#…`), `DUE#<hour>` items, `RESCHEDULE` items | Sending each trip reminder once, at the right local time | Yes | `DELETE /v1/me`; DynamoDB TTL 30 days after the reminder was due (the index item 1 day after, the recompute item within 7 days) |
| Announcement audience: user id, install id, platform, app version, locale (a copy of the device record's fields, so an announcement can be sent without reading every device) | one item per install with announcements on (`AUDIENCE#ANNOUNCEMENTS`) | Sending announcements to the devices that chose them, with the operator's filters (platform, app version, locale) | Yes | Removed when announcements are turned off, the device is removed or `DELETE /v1/me`; otherwise DynamoDB TTL with the device record (90 days after the app last registered it) |
| Announcement delivery records: announcement id and install id | one item per device an announcement was sent to (`ANNOUNCEMENTSENT#<id>`) | Sending each announcement to a device once (a record of the attempt, not proof of delivery) | Yes, through the install id | DynamoDB TTL 30 days after the send. Not removed by `DELETE /v1/me` (they hold no user id), so they lapse within 30 days |
| Trips: name, destinations (places, coordinates, dates, notes the user types), timestamps | trip items (max 1 MB per trip) | The app's core function: saving trips | Yes | `DELETE /v1/me` |
| Hash of a used sign-in token (SHA-256 of the Apple or Google ID token's signature; no token, email or user id) | used-token items (`USEDTOKEN#<hash>`) | Refuses a second sign-in with the same token (replay protection) | No | DynamoDB TTL, 15 minutes after sign-in (TTL deletes within about two days of that) |
| Request metadata (IP address, path, status, user agent) | API Gateway access logs and Lambda logs (CloudWatch Logs) | Operating and debugging the API | Not by us; the logs have no user id | Automatically after 14 days (log group retention, set in `template.yaml`) |

Not collected by the backend: precise device location (coordinates in trips are places the user chose, not where they are), contacts, photos, advertising identifiers, analytics, payment data. No data is sold or used for tracking.

## Where it lives

- Everything we run is on AWS in region `eu-north-1` (Stockholm, EU): the database (DynamoDB), sign-in (Cognito), the API (API Gateway and Lambda) and its logs (CloudWatch Logs). One AWS account per environment (dev, staging, prod).
- Before 2026-12-11 the API ran on Vercel with a Supabase Postgres database in `eu-west-1` (Ireland). That setup is retired; the old Supabase project still exists until it is deleted, and holds only test data.
- Sign-in: Apple and Google. They tell us who the user is; we send them nothing except, on account deletion, the revoke request (backlog #3, not verified yet).
- Push: Apple's push service (APNs). We send it the device token and the notification text; it delivers to the device. Trip reminders say only what the user already sees in the app; announcements carry no trip content.

## Gaps the policy has to be honest about

1. **Data export is manual.** Users ask by email; the operator runs the private `POST /v1/admin/export` (README, "Data export"), after confirming the requester owns the account, and sends the JSON back (profile, sign-in identities, trips and push devices). Needs `ADMIN_API_KEY` on the environment. There is deliberately no export endpoint for users.
2. **Apple token revoke on deletion** is implemented (`X-Apple-Authorization-Code`, README) but not yet verified against Apple (backlog #3).
3. **Log retention** is 14 days (CloudWatch Logs), once the AWS deployment is live (serverless plan, Phases 2 and 5).
4. **Backups** (backlog #10) will hold deleted data for the backup window once enabled; the policy should say so.

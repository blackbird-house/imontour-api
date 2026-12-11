# Push stages 2 and 3: decisions

Answers to sections 2 to 4 of the app's request [`docs/api/push-requirements.md`](https://github.com/blackbird-house/imontour/blob/develop/docs/api/push-requirements.md) in blackbird-house/imontour, and the design of the reminder scheduler, device retention and the announcement tool. Decided 2026-12-11 (Task Master `push/6`). Stage 1 (devices, APNs sender, test push) is in [`docs/superpowers/specs/2026-11-26-push-devices-design.md`](../superpowers/specs/2026-11-26-push-devices-design.md). The reply to the app team is [`docs/ios-push-answers.md`](../ios-push-answers.md).

The stage 1 spec planned the tick around Vercel crons. Vercel is retired: the API runs on Lambda, API Gateway HTTP API and one DynamoDB table (provisioned capacity, no secondary index), deployed with SAM in eu-north-1. Everything below is designed for that stack and the $10/month cap (dev $2, staging $2, prod $6).

Each decision gives the reason and the option we rejected. **Owner** marks a step that needs a person, not code.

## Cost summary

Every piece is inside an AWS free tier at our expected usage, so **the added cost is $0 a month in each environment**. Prices are for eu-north-1, checked 2026-12-11. Each environment is its own AWS project (account), so each gets its own free tier.

| Piece | Usage per environment per month | Free tier | Cost |
|---|---|---|---|
| EventBridge Scheduler, one schedule every 15 minutes | 2,976 invocations (31 days × 96) | 14,000,000 invocations a month | $0 |
| Lambda tick function, 256 MB arm64 | 2,976 invocations, about 1 s each when idle: about 750 GB-s | 1,000,000 requests and 400,000 GB-s a month | $0 |
| DynamoDB reads and writes | inside the table's existing provisioned capacity (dev and staging 5/5, prod 15/15); no new table and no secondary index | 25 RCU and 25 WCU provisioned, 25 GB storage | $0 |
| DynamoDB TTL deletes (device retention, old ledger rows) | any number | TTL deletes are free and use no write capacity | $0 |
| CloudWatch Logs for the tick | a few MB (one line per tick that does work) | 5 GB ingest a month; 14-day retention as for the other functions | $0 |
| APNs | any number | Apple charges nothing | $0 |

The one thing that would cost money is outgrowing the provisioned capacity, which the tick avoids by pacing itself (decision 1). Past roughly 14 million scheduled invocations, Scheduler costs $1.00 per million; we use about 3,000.

## 1. The tick

**Decision: an EventBridge Scheduler schedule that invokes a dedicated Lambda function (`PushTickFunction`) every 15 minutes, at :00, :15, :30 and :45 UTC** (`cron(0/15 * * * ? *)`, flexible time window off, a retry policy of 2 attempts, maximum event age 10 minutes).

- **Why every 15 minutes.** Reminders are due at 09:00 and 18:00 local time, and some time zones are offset by 30 or 45 minutes (India, Nepal, parts of Australia). A tick on every quarter hour reaches each local 09:00 and 18:00 on time, whatever the zone. Hourly would send Indian reminders 30 minutes late; every minute would add invocations for nothing.
- **What one tick does**, in this order, each step paced so it never uses more than half of the table's provisioned capacity and stops at a time budget (timeout 60 s, work stops at 45 s), leaving the rest for the next tick:
  1. **Reschedules users marked for rescheduling** (decision 2): recomputes their reminders and updates the ledger.
  2. **Sends due reminders** whose due time is between 3 hours ago and now.
  3. **Continues announcements** that are due or partly sent (decision 5).
- **Behind what.** The function has no HTTP route, so no secret is needed: only the schedule's role may invoke it.
- **Why Scheduler and not an EventBridge rule with a schedule expression.** Both are free at this volume (scheduled rules are AWS events and not billed). AWS now points time-based triggers at Scheduler: it has a per-target retry policy and maximum event age, and it is where one-time schedules would live if we ever need them. The cost of choosing it is one extra IAM role (Scheduler assumes a role to invoke the function), and that is a change to `bootstrap.yaml` either way (below).
- **Rejected.** The options in the stage 1 spec: Vercel Pro crons (Vercel is retired), Supabase `pg_cron` (Supabase is going, and it would call back over the internet into a public route that needs a secret), a GitHub Actions schedule (best effort, often 10 to 30 minutes late, and a public route with a secret). One EventBridge Scheduler one-time schedule per reminder: exact times and no tick, but thousands of schedules to create, move and delete on every trip edit, and the ledger is still needed because delivery is at least once. DynamoDB Streams into a Lambda: good for "a trip changed", useless for "it is 09:00 in Kolkata"; and a dirty mark on the tick does the same job with no new trigger (decision 2).

**Owner, before task 7 deploys:** the tick needs changes on the stop list, which the owner approves and deploys:

- `template.yaml`: the function, its log group (14 days), the schedule, and Scheduler's role. Scheduler's role is allowed only `lambda:InvokeFunction` on the tick function.
- `bootstrap.yaml`, which the owner redeploys in each project:
  - the CloudFormation role may manage `scheduler:*Schedule` on `imontour-api-*` schedules;
  - it may pass `imontour-api-*` roles to `scheduler.amazonaws.com` (today only `lambda.amazonaws.com`);
  - the function boundary allows `lambda:InvokeFunction` on `imontour-api-*` functions, or Scheduler's role gets its own small boundary.
- `scripts/aws-guardrails.sh`: an alarm on tick errors next to the existing ones.

None of this adds spend.

## 2. The reminder ledger: exactly once, and an edit replaces

**Decision: reminders are computed when something changes, stored as ledger rows in the user's partition, and indexed by due hour, so the tick only reads what is due.**

Items (single table, no secondary index; `expiresAt` is the table's existing TTL attribute):

| Item | Key | Holds |
|---|---|---|
| Ledger row | `pk=USER#<userId>`, `sk=REMINDER#<reminderId>` | installId, tripId, destinationId, kind, local date, `dueAt` (UTC), state `pending` / `sending` / `sent` / `skipped`, `expiresAt` = due + 30 days |
| Due pointer | `pk=DUE#<UTC date and hour of dueAt>`, `sk=<dueAt>#<userId>#<reminderId>` | nothing else; written and deleted in the same transaction as its pending ledger row |
| Reschedule mark | `pk=RESCHEDULE`, `sk=USER#<userId>` | when it was marked; `expiresAt` 7 days as a safety net |

- **`reminderId`** is a hash of (installId, tripId, destinationId, kind, local date), the key the app asked for. It is also the `apns-collapse-id`, so if a send were ever repeated the phone would replace the notification instead of showing it twice.
- **Marking for rescheduling.** A trip create, replace, rename or delete, a device upsert that changes the token, time zone, owner or preferences, a device delete and an install moving between accounts (both users) each write a reschedule mark in the same request, at 1 WCU. The request does no scheduling work, so the app's calls stay as fast as today, and a crash between the change and the reschedule loses nothing: the mark stays until the tick handles it.
- **Rescheduling a user** (tick step 1): one `Query` of the user's partition returns the trips, the devices and the ledger rows together. The tick computes the wanted set of pending reminders and diffs it with the stored one:
  - it adds missing rows with `attribute_not_exists`, so a row already `sent` is never recreated;
  - it deletes pending rows that are no longer wanted, with their due pointers;
  - it deletes the mark only if it was not marked again meanwhile, using a condition on the mark's time.

  So editing a trip's dates replaces its pending reminder instead of adding one.
- **Sending** (tick step 2): it queries the due pointers for the last 3 hours (4 partitions), and for each one:
  1. It claims the ledger row with a conditional update from `pending` to `sending`, with a 5-minute lease. If two ticks ever overlap, only one wins.
  2. It re-reads the device and the trip, and skips the reminder (state `skipped`) when any of these holds: the device is gone or no longer this user's; it has no token; `tripReminders` is off; the trip is gone; the reminder is more than 3 hours late; or the fresh-local-schedule rule applies (decision 4).
  3. Otherwise it sends with `apns-expiration` = due + 3 hours.
  4. On `delivered` it marks the row `sent` and deletes the due pointer.
  5. On `token_invalid` it removes the device (as stage 1 does) and marks the row `skipped`.
  6. On `failed` it puts the row back to `pending` for the next tick, until the 3-hour window closes.
- **"Exactly once" in practice.** The claim makes it at most once per ledger row. A crash after the claim and before the APNs call loses that one reminder, which beats sending it twice. A crash after the APNs call and before `sent` leaves a lease, which runs out and leads to one resend: the collapse id makes the phone replace the first one. Nothing on our side can make an external HTTP call exactly once; this is the closest we get.
- **What is computed** (the app's rules, unchanged):
  - **Which trips:** anchored trips with future dates, meaning destinations whose timing has a real `startDay` (not a placeholder).
  - **Trip starts:** 09:00 in the device's time zone, `tripStartLeadDays` before the first destination's start day; none when the lead is 0.
  - **Leaving soon:** 18:00 local on the evening before each transition day. We take a transition day to be the start day of each destination after the first. The reply asks the app to confirm this.
  - **No reminder for a time already past** when it is computed.
  - **Horizon:** reminders are computed for the whole future of the trip. A trip has at most 200 destinations and a user at most 20 devices, so a user's ledger stays small.
- **Capacity.** A reschedule that changes nothing costs one `Query` (a few RCU). A reminder costs about 7 WCU over its life: the transactional add of two items (transactions cost double), the claim, marking it `sent` and deleting its pointer. At half the write capacity for 45 seconds, that is about 15 reminders per tick in dev and staging and about 50 in prod, which is far above our expected volume (tens of users). If a busy 09:00 ever needs more, the tick carries the rest to the next quarter hour, still inside the 3-hour window.
- **Rejected.** Computing reminders on every tick for every user: a `Scan` of the whole table every 15 minutes, which grows with the table and would eat the provisioned reads. Rescheduling inside the API request: slower trip saves, and a lost reschedule if the request dies after the trip write. A global secondary index on due time: costs part of the 25/25 free capacity, and we dropped `GSI1` in [#34](https://github.com/blackbird-house/imontour-api/pull/34) to keep it all for the table.

## 3. Question 1: all anchored future trips, or only the last-opened one

**Decision: all of the account's anchored trips with future dates, as the app proposed.** The server has them all and the skip rule in decision 4 stops double reminders for the one trip a device schedules locally.

## 4. Question 2: which trip field to compare with `localRemindersSyncedAt`

**Decision: compare the trip's `revision`, which the app reports as a new preference `localReminderTripRevision` (integer).** Skip the (device, trip) pair when `localReminderTripId` is the trip's id **and** `localReminderTripRevision` equals the trip's current revision.

- **Why.** The revision is the trip's version: it goes up on every change, it is the `ETag` the app already holds, and comparing it needs no clocks. `updatedAt` is stamped by the server's clock and `localRemindersSyncedAt` by the phone's, so a phone clock a few minutes fast would make a stale local schedule look fresh and the reminder would be missed.
- **No contract change.** `preferences` already accepts unknown keys, so the app can send `localReminderTripRevision` today. Until it does, the server falls back to the rule the app proposed (`updatedAt` not later than `localRemindersSyncedAt`), so nothing breaks while the two sides roll out.
- **Rejected.** `updatedAt` alone: clock skew between phone and server, for the reason above.

## 5. Announcements

**Decision: a private admin route, `POST /v1/admin/announcements`, behind `ADMIN_API_KEY` like `POST /v1/admin/export`, sent on the tick.** It is not in the app's contract.

- **Body:**
  - `title` and `body` as maps from locale to text, with `en` required as the fallback;
  - optional filters `platforms`, `minAppVersion` and `locales`;
  - optional `sendAt`, which defaults to now;
  - `dryRun`.
- **Answer:** the number of devices it would reach. A dry run stores nothing.
- **Who receives it.** Devices with `announcements` true and a token that pass the filters. They are found without a `Scan`: a device upsert keeps an **announcement audience** item (`pk=AUDIENCE#ANNOUNCEMENTS`, `sk=<installId>`, with userId, platform, appVersion, locale and the device's `expiresAt`) in the same transaction, present only while `announcements` is true. The tick queries that one partition.
- **Sending.** The announcement is stored (`pk=ANNOUNCEMENT`, `sk=<sendAt>#<id>`) and the tick sends it in paced batches. A cursor on the item says where it got to, so it can span several ticks. A conditional ledger row per (announcement, install), with a 30-day TTL, means it goes once per device even if a tick is retried. Payload: literal `title` and `body` in the device's locale (English otherwise), `kind: "announcement"`, no ids, no trip content.
- **Rate limit:** one announcement per environment per 24 hours, enforced with a conditional write. A second one is `429` with `Retry-After`. A dry run is always allowed.
- **Account deletion** also removes the user's audience items, so their locale and app version don't outlive the account.
- **Rejected.** A local script with AWS credentials: it would need a person's AWS access to the table, and the admin route already has the key pattern and the export precedent. A `Scan` of all devices per announcement: it grows with the table.

## 6. Question 3: time-zone drift between app launches

**Decision: accepted, as the app proposed.** Between launches the server uses the last time zone the app sent. When the app sends a new `timeZone`, the device is marked for rescheduling and its pending reminders move to the new zone on the next tick. The worst case is one reminder at 09:00 in the zone the person just left.

## 7. Question 4: one install id moved between accounts on a shared iPad

**Decision: fine for the data model.** One device record per install is what stage 1 built (`pk=INSTALL#<installId>`, `sk=OWNER`).

- When an install moves, both the old and the new owner are marked for rescheduling. The old owner's pending reminders for that install are dropped, and the new owner's are computed.
- The send-time check (the device must still belong to the reminder's user) covers the minutes in between, so the iPad never shows the previous account's trips.

## 8. Device retention: the 90-day purge

**Decision: DynamoDB TTL, not a job on the tick.**

- **What gets a TTL.** A device upsert sets `expiresAt` to 90 days after the upsert (the server's clock, not the app's `lastActiveAt`) on three items:
  - the device item;
  - its install owner item;
  - its announcement audience item.

  The app upserts at most once an hour while it is used, so an active device never expires.
- **Reads filter expired items** (`expiresAt` greater than now), because TTL deletes within a few days of expiry, not at once. This covers the device list, the 20-device cap, the send-time check and the audience query.
- **Ledger rows expire on their own:** 30 days after their due time.
- **Why.** TTL deletes are free, use no write capacity and need no code on the tick. The table already has TTL on `expiresAt` for used sign-in tokens.
- **Privacy.** The privacy policy and `docs/legal/data-inventory.md` say a device not seen for 90 days is removed, typically within a few days after that. Task 8 updates the wording.
- **Rejected.** A purge on the tick: a `Scan` of every device every day (there is no index on `lastActiveAt`), and code to keep.

## 9. Localization keys

**Open, waiting on the app team:** the key list and argument order for trip reminders (`title-loc-key`, `loc-key`, `loc-args`). Task 7 builds against our proposal and marks the keys provisional until the app confirms. The proposal:

- `PUSH_TRIP_START_TITLE` and `PUSH_TRIP_START_BODY`, args `[leadDays, destinationName]`;
- `PUSH_LEAVING_SOON_TITLE` and `PUSH_LEAVING_SOON_BODY`, args `[fromDestinationName, toDestinationName]`.

## What changes in the tasks

- `push/7`: builds the tick, the ledger and the reschedule marks as above. Its infra waits for the owner's approval (decision 1).
- `push/8`: is now the TTL and the read filters. It no longer depends on the scheduler.
- `push/9`: builds the admin route and the audience items, and sends on the tick from `push/7`.
- `push/10`: unchanged in scope, without Vercel.

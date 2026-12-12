# Push stages 2 and 3: decisions

Answers to sections 2 to 4 of the app's request [`docs/api/push-requirements.md`](https://github.com/blackbird-house/imontour/blob/develop/docs/api/push-requirements.md) in blackbird-house/imontour, and the design of the reminder scheduler, device retention and the announcement tool. Decided 2026-12-11 (Task Master `push/6`). Stage 1 (devices, APNs sender, test push) is in [`docs/superpowers/specs/2026-11-26-push-devices-design.md`](../superpowers/specs/2026-11-26-push-devices-design.md). The reply to the app team is [`docs/ios-push-answers.md`](../ios-push-answers.md).

The stage 1 spec planned the tick around Vercel crons. Vercel is retired: the API runs on Lambda, API Gateway HTTP API and one DynamoDB table (provisioned capacity, no secondary index), deployed with SAM in eu-north-1. Everything below is designed for that stack and the $10/month cap (dev $2, staging $2, prod $6).

Each decision gives the reason and the option we rejected. **Owner** marks a step that needs a person, not code.

## Cost summary

Every piece is inside an AWS free tier at our expected usage, so **the added cost is $0 a month in each environment**. Prices are for eu-north-1, checked 2026-12-11. Each environment is its own AWS project (account). Whether the free tier is per project or shared by the three is not confirmed (see the note in `template.yaml`), and the answer is $0 either way: three environments together use about 9,000 Scheduler invocations and 2,300 GB-s of Lambda a month.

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
  - the CloudFormation role gets `scheduler:CreateSchedule`, `UpdateSchedule`, `DeleteSchedule`, `GetSchedule` and `TagResource` on `imontour-api-*` schedules;
  - a new `iam:PassRole` statement for `imontour-api-*` roles with `iam:PassedToService: scheduler.amazonaws.com` (the existing one is conditioned on `lambda.amazonaws.com`);
  - Scheduler's role is created like the function roles, so it must carry the function boundary (`iam:CreateRole` requires it); the boundary therefore gains `lambda:InvokeFunction` on `imontour-api-*` functions. Declare the role in the template with that boundary rather than letting SAM's `ScheduleV2` event create one without it.
- **Check first, in dev:** the projects are on the new AWS experience's Free plan (checked 2026-12-11 on dev: `FREE`, `ACTIVE`). Amazon EventBridge is on its list of Free plan services, but the list does not name Scheduler separately. If the managed SCP refuses `scheduler:*`, use an EventBridge rule with the same cron expression and a Lambda permission instead: also $0, and no extra role.
- `scripts/aws-guardrails.sh`: an alarm on tick errors next to the existing ones.

**As built in task 7 (2026-12-12):**

- The schedule is SAM's `ScheduleV2` event with `PermissionsBoundary` set to the function boundary, so the role SAM creates carries it; no hand-declared role was needed. It never retries, and the function's async invocations don't either (`MaximumRetryAttempts: 0` on both): the next tick carries on, and a retry would only overlap it.
- The pacing rates are `TickRead`/`TickWrite` in `template.yaml`'s `StageSettings` (half of each table's capacity: 2.5/2.5 in dev and staging, 7.5/7.5 in prod), passed as `TICK_READ_UNITS_PER_SECOND` and `TICK_WRITE_UNITS_PER_SECOND`. Every table call of the tick counts, the device and trip reads included.
- No new alarm: `infra/aws/guardrails.yaml`'s `LambdaErrors` alarm is account-wide (no function dimension), so it already fires on a failed tick, and another alarm would go past the 10 free ones (prod 6, dev 2, staging 2).
- After the independent review: delivery is at least once, collapsed (a crash or an APNs timeout after Apple accepted a message resends it after the 5-minute lease; the collapse id replaces the first on the phone). Reminders are planned from the start of the send window, so one already due is kept for the send step; this also means a trip added or edited so that a reminder fell due less than 3 hours ago gets it, late, where before it got none (intended: it is inside the window decision 1 allows). One failing user or reminder no longer stops the others; the run fails afterwards so the errors alarm fires. Trip writes mark the user before and after the write (the second mark is best effort, so a throttled mark never fails a stored change). A transaction cancelled by a throttle or conflict is retried at the next tick, never taken for a lost condition.
- The order to deploy: the owner redeploys `bootstrap.yaml` in the project first, then the app stack. The Scheduler check above still comes first, in dev.

None of this adds spend.

## 2. The reminder ledger: at least once (collapsed), and an edit replaces

**Decision: reminders are computed when something changes, stored as ledger rows in the user's partition, and indexed by due hour, so the tick only reads what is due.**

Items (single table, no secondary index; `expiresAt` is the table's existing TTL attribute, a Number in epoch seconds, as `DynamoUsedTokenStore` writes it):

| Item | Key | Holds |
|---|---|---|
| Ledger row | `pk=USER#<userId>`, `sk=REMINDER#<reminderId>` | installId, tripId, destinationId, kind, local date, `dueAt` (UTC), state `pending` / `sending` / `sent` / `skipped`, `expiresAt` = due + 30 days |
| Due pointer | `pk=DUE#<UTC date and hour of dueAt>`, `sk=<dueAt>#<userId>#<reminderId>` | nothing else; written and deleted in the same transaction as its pending ledger row; `expiresAt` = due + 1 day, so a pointer can never outlive its window |
| Reschedule mark | `pk=RESCHEDULE`, `sk=USER#<userId>` | when it was marked; `expiresAt` 7 days as a safety net |

- **`reminderId`** is a hash of (installId, tripId, destinationId, kind, local date), the key the app asked for. It is also the `apns-collapse-id`, so if a send were ever repeated the phone would replace the notification instead of showing it twice.
- **Marking for rescheduling.** A trip create, replace, rename or delete, a device upsert that changes the token, time zone, owner or preferences, a device delete and an install moving between accounts (both users) each write a reschedule mark in the same request, at 1 WCU. The request does no scheduling work, so the app's calls stay as fast as today, and a crash between the change and the reschedule loses nothing: the mark stays until the tick handles it.
- **Rescheduling a user** (tick step 1): one `Query` of the user's partition returns the trips, the devices and the ledger rows together. The tick computes the wanted set of pending reminders and diffs it with the stored one:
  - it adds missing rows with `attribute_not_exists`, so a row already `sent`, `sending` or `skipped` is never recreated;
  - it moves a row whose id is still wanted but whose `dueAt` changed (a new time zone keeps the local date, so the id stays the same): it updates `dueAt` and replaces the due pointer, in one transaction, on condition that the row is still `pending`;
  - it deletes rows that are no longer wanted, with their due pointers, on condition that they are still `pending`, so it never removes a row a tick has just claimed;
  - it deletes the mark only if it was not marked again meanwhile, using a condition on the mark's time.

  So editing a trip's dates replaces its pending reminder instead of adding one.
- **Sending** (tick step 2): it queries the due pointers for the last 3 hours (4 partitions), and for each one:
  1. It claims the ledger row with a conditional update from `pending` to `sending`, with a 5-minute lease. If two ticks ever overlap, only one wins. A pointer whose ledger row is missing (the account was deleted) is deleted and skipped.
  2. It re-reads the device and the trip, and skips the reminder (state `skipped`) when any of these holds: the device is gone or no longer this user's; it has no token; `tripReminders` is off; the trip is gone; the reminder is more than 3 hours late; or the fresh-local-schedule rule applies (decision 4).
  3. Otherwise it sends with `apns-expiration` = due + 3 hours.
  4. On `delivered` it marks the row `sent` and deletes the due pointer.
  5. On `token_invalid` it removes the device (as stage 1 does) and marks the row `skipped`.
  6. On `failed` it puts the row back to `pending` for the next tick, until the 3-hour window closes.
- **At least once, collapsed.** A row whose lease ran out (the tick died after claiming it) is claimed again by a later tick, inside the 3-hour window. So a crash between the APNs call and marking it `sent` can lead to one resend, and the collapse id makes the phone replace the first notification rather than show two. A crash before the APNs call just sends it on the next tick. Nothing on our side can make an external HTTP call exactly once; per ledger row this gives one notification on the phone, which is what the app asked for.
- **What is computed** (the app's rules, unchanged):
  - **Which trips:** anchored trips with future dates, meaning destinations whose timing has a real `startDay` (not a placeholder).
  - **Trip starts:** 09:00 in the device's time zone, `tripStartLeadDays` before the first destination's start day; none when the lead is 0.
  - **Leaving soon:** 18:00 local on the evening before each transition day. We take a transition day to be the start day of each destination after the first. The reply asks the app to confirm this.
  - **No reminder for a time already past** when it is computed.
  - **Daylight saving:** 09:00 and 18:00 never fall in a DST gap or overlap in any current zone (changes happen at night), but if a zone ever moves one there, the earlier instant is used for an overlap and the time just after the gap for a gap, as `Temporal` does by default.
  - **Horizon:** reminders are computed for the whole future of the trip. A trip has at most 200 destinations and a user at most 20 devices, so a user's ledger stays small.
- **Capacity.** A reschedule reads the user's whole partition, and trips are full documents (up to 200 destinations), so a user with many large trips costs tens of RCU. The reschedule paces its reads to the same half-capacity budget as the writes, and the trips read only the attributes it needs (`ProjectionExpression` on the destinations' ids and timing), so a heavy user can take more than one tick, never more than the capacity. A reminder costs about 7 WCU over its life: the transactional add of two items (transactions cost double), the claim, marking it `sent` and deleting its pointer. At half the write capacity for 45 seconds, that is about 15 reminders per tick in dev and staging and about 50 in prod, which is far above our expected volume (tens of users). If a busy 09:00 ever needs more, the tick carries the rest to the next quarter hour, still inside the 3-hour window, so a reminder is usually sent within 15 minutes of its time but can be later on a busy morning.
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
- **Account deletion** also removes the user's audience items, so their locale and app version don't outlive the account. Its due pointers hold only ids and expire within a day; the tick deletes any it meets with no ledger row.
- **Rejected.** A local script with AWS credentials: it would need a person's AWS access to the table, and the admin route already has the key pattern and the export precedent. A `Scan` of all devices per announcement: it grows with the table.

**As built in task 9 (2026-12-12):**

- A device is recorded (`pk=ANNOUNCEMENTSENT#<id>`, `sk=INSTALL#<installId>`) before it is sent to, so a retried or overlapping tick does not send it again; a tick that dies between the two loses that one device. A retryable APNs failure (no answer, 403, 429, 5xx) takes the record back and stops that announcement until the next tick, so an unanswered request can be sent twice (the collapse id replaces the first on the phone). A device that fails on three ticks is left behind and counted as a tick error, which fires the errors alarm. Any other failure is logged and skipped.
- `dryRun` is required in the body: a forgotten field must not mean "send".
- A sent announcement is deleted. One not finished 7 days after `sendAt` expires. `sendAt` is at most 30 days ahead.
- The daily limit is one item (`pk=ANNOUNCEMENT_LIMIT`), written in the same transaction as the announcement, counted from when the request is accepted, not from `sendAt`.
- The send step re-reads each device, so turning announcements off stops one already queued.
- Devices registered before this shipped have no audience item until their next registration.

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

**Why no ADR.** None of these choices is hard to reverse: the tick is one schedule, and the due pointers are plain items that a secondary index could replace later by backfilling it from the ledger rows. The decisions live here and in the tasks.
- `push/9`: builds the admin route and the audience items, and sends on the tick from `push/7`.
- `push/10`: unchanged in scope, without Vercel.

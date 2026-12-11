---
status: proposed
---

# DynamoDB sort orders and write capacity

**Proposed, waiting on the owner.** Nothing in this ADR is decided until the owner chooses an option for each question and the status becomes `accepted`.

The API keeps everything in one DynamoDB table, `imontour-<stage>`, keyed only by `pk` and `sk`. It has no secondary index since GSI1 was dropped in #34. Several lists need an order the keys don't give:

- trips newest first (`serverless/4.8`)
- the operator export finding a user by email without a scan (`serverless/4.9`)
- the chat inbox by last activity (`chat/4`)
- followers, following and follow requests newest first (`follow/6`, `follow/7`)
- a profile's shared trips by last update (`follow/9`)

Chat also writes far more than the API does today. The table runs on provisioned capacity inside the free 25 WCU/25 RCU, all of it already given out: dev 5/5, staging 5/5, prod 15/15. The $10/month cap in `CLAUDE.md` covers every environment.

Prices are eu-north-1 list prices from the AWS Price List API, read on 2026-12-11:

| What | Price | Per month |
|---|---|---|
| Write capacity unit (WCU) | $0.000698 per hour | about $0.51 |
| Read capacity unit (RCU) | $0.00014 per hour | about $0.10 |
| On-demand writes | $0.67 per million | |
| On-demand reads | $0.1345 per million | |
| Storage beyond the free 25 GB | | $0.269 per GB |

## Question 1: how lists get their order

### Options

**(a) One local secondary index, `lsi1`, on (`pk`, `lsi1sk`), created with the table.**
- Items that need an order set `lsi1sk`, for example:
  - `TRIP#<updatedAt>#<id>`
  - `CONVACT#<lastActivityAt>#<id>`
  - `FOLLOWER#<acceptedAt>#<id>`
  - `SHARED#<updatedAt>#<id>`
- One index serves every list inside a person's partition: 4.8, the inbox, the follow lists and shared trips.
- **Cost:** no capacity of its own. It uses the table's capacity: each write to an item that carries `lsi1sk` costs one more write unit, and an update that changes `lsi1sk` costs two.
- **Limits:**
  - An LSI can only be created together with the table. It cannot be added or removed later without a new table and a copy of the data.
  - Each `pk` value (one person's partition) is capped at 10 GB.
- **Timing:** on 2026-12-11 the dev and staging tables did not exist yet. The prod check was not allowed. So this choice is free only before the first deploy.

**(b) Global secondary indexes, one for each order.**
- **Cost:** each GSI needs its own provisioned capacity. At 1 WCU/1 RCU that is about $0.61 per GSI per environment per month, so about $1.84 a month for one GSI across the three environments. The alternative is to take that capacity out of the table's 25/25.
- **Benefits:**
  - A GSI can be added and removed at any time.
  - It is the only kind of index that can look across partitions, which 4.9 needs.
- **Drawback:** its reads are eventually consistent.

**(c) No index.**
- A list is read in key order and sorted in memory. That works only while a list stays small: a person's trips, conversations and shared trips.
- A cross-partition lookup is a second item written with the record, the way `IDENTITY#<iss>#<sub>/OWNER` already resolves sign-ins. For 4.9 that item would be `EMAIL#<normalised email>/USER#<id>`.
- **Cost:** free.
- **Drawbacks:**
  - Every page of a sorted list reads the whole list.
  - Follower lists can grow without bound, so they stay in id order.

### Recommendation

**(a) for the per-person orders, plus (c)'s lookup item for 4.9.**
- The LSI is free and covers five lists with one index.
- The email lookup item is free and strongly consistent, and it follows a pattern already in the code.
- The 10 GB per person limit is far above what a person's trips and chat metadata reach.

Messages are not affected: they live in `CONV#<id>` partitions with a sequence sort key.

If (a) is chosen, it has to land in `template.yaml` before the first deploy. `scripts/lib/tableDefinition.ts` (on `epic/serverless`) copies GSIs to DynamoDB Local, so it has to copy `LocalSecondaryIndexes` too.

## Question 2: write capacity once chat exists

### The problem

- One short text message touches about 9 items in one transaction (see `chat/2`):
  - the conversation's metadata
  - the message
  - its idempotency guard
  - two memberships
  - two events
  - two event-log heads
- A transaction costs 2 WCU per item per KB, so one message costs about 18 WCU. With (a), each membership update that changes `lsi1sk` adds about 2 more.
- Burst capacity absorbs single sends. But prod's 15 WCU sustains under one message a second, and dev's 5 WCU sustains about one every four seconds.

### Options

**(a) Keep the current provisioned shares.**
- **Cost:** free.
- **How it works:** add CloudWatch alarms on throttled requests, and revisit when chat is measured on DynamoDB Local in `chat/5`.
- **Drawback:** throttling becomes visible as `503`s under real load.

**(b) Rebalance the 25/25 toward prod.**
- For example, dev 3/3, staging 3/3, prod 19/19.
- **Cost:** free.
- **Drawbacks:** it buys little headroom, and dev and staging tests may throttle.

**(c) Buy provisioned capacity above the free share.**
- **Cost:** about $0.51 per WCU per month. For example, prod at 30 WCU costs about $7.70 a month: most of the cap.

**(d) On-demand billing for the table, in one environment or all.**
- **Cost:** pay per request with no free capacity.
- At 100,000 messages a month, about 2 million write units come to about $1.34. Today's trip and user traffic adds pennies.
- **Benefit:** no throttling.
- **Drawbacks:**
  - The bill follows traffic, so a runaway client costs money instead of throttling. API Gateway's stage throttling still caps requests per second.
  - It leaves the "provisioned inside the free tier" preference in `CLAUDE.md`, so that rule would change with this ADR.

### Recommendation

**(a) now, and decide between (b) and (d) for prod when `chat/5` has measured numbers.**
- Chat is not built yet, so paying for capacity now buys nothing.
- If prod needs more than 15 WCU, (d) is cheaper than (c) at launch traffic and never throttles.
- Pair (d) with the existing budget alerts.

## Consequences (if both recommendations are accepted)

- `template.yaml` gains `LocalSecondaryIndexes` (`lsi1`, projection `ALL` or `KEYS_ONLY`, decided in the change) and the `lsi1sk` attribute before the first deploy. This is a stop-list change, made by its own task. `serverless/4.8` and the ordered lists in `chat/4`, `follow/6`, `follow/7` and `follow/9` use it.
- `serverless/4.9` is built with an `EMAIL#` lookup item, kept in step with the email on every profile write and removed with the account. Its deferral ends.
- Throttling alarms join the guardrails in `infra/aws/`. The capacity question comes back to the owner with `chat/5`'s measurements.
- `CLAUDE.md` gets one line for each rule and links here.

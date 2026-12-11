---
status: proposed
---

# DynamoDB sort orders: one local secondary index plus lookup items

**Proposed, waiting on the owner.** Nothing in this ADR is decided until the owner picks an option and the status becomes `accepted`. In the chat and follow tasks this question is called **D1**.

## Context

The table `imontour-<stage>` is keyed only by `pk` and `sk`. It has had no index since GSI1 was dropped in #34. Several lists need an order or a lookup that the keys don't give:

- trips newest first (`serverless/4.8`)
- the operator export finding a user by email without a scan (`serverless/4.9`)
- the chat inbox by last activity (`chat/4`)
- followers, following and requests newest first (`follow/6`, `follow/7`)
- a profile's shared trips by last update (`follow/9`)

Prices below are eu-north-1 list prices from the AWS Price List API, read on 2026-12-11: about $0.51 per write capacity unit (WCU) a month and $0.10 per read capacity unit (RCU) a month.

## Options

**(a) One local secondary index (LSI), `lsi1` on (`pk`, `lsi1sk`), created with the table.**
- **How it works:** items that need an order set `lsi1sk`, for example `TRIP#<updatedAt>#<id>`, `CONVACT#<lastActivityAt>#<id>`, `FOLLOWER#<acceptedAt>#<id>` or `SHARED#<updatedAt>#<id>`. One index serves every ordered list inside a person's partition.
- **Bill:** no separate charge. The index spends the table's own write capacity. With projection `ALL`, every write to an item that carries `lsi1sk` writes the index entry again (per KB), and the index stores those items twice. With `KEYS_ONLY`, only a change of `lsi1sk` writes the index (2 units: remove the old entry, add the new one), but each list page then needs a second read (`BatchGetItem`).
- **Limits:**
  - An LSI can only be created together with the table.
  - Adding one later means a new table under a new name (the table has a fixed name and is retained), plus a copy of the data.
  - Once the table has an LSI, every partition-key value is capped at 10 GB, counting its items and their index entries.
  - A person's trips, conversations and shared trips are far below that.
  - Followers are the one list that can grow large, but 10 GB is millions of small follower entries.
  - Conversation and event partitions are capped too, but a conversation's text stays far below 10 GB.
- **Timing:** on 2026-12-11 the dev and staging tables did not exist; prod could not be checked. So this option is cheap only before the first deploy.

**(b) Global secondary indexes (GSIs), one for each order.**
- **Bill:** each GSI has its own provisioned capacity. At 1 WCU/1 RCU that is about $0.61 per GSI per environment per month, about $1.84 a month for one GSI across three environments. Alternatively, the capacity comes out of the table's free 25/25, all of which is already given out.
- **Strengths:** a GSI can be added or removed at any time, and it is the only index that looks across partitions.
- **Drawbacks:** reads are eventually consistent, and the existing guardrail alarms don't watch GSI capacity.

**(c) No index.**
- **How it works:** small lists are read in key order and sorted in memory. A cross-partition lookup is a second item written with the record, as `IDENTITY#<iss>#<sub>/OWNER` already does for sign-in. For 4.9 that item is `EMAIL#<normalised email>/USER#<id>`.
- **Bill:** free.
- **Drawbacks:** every page of a sorted list reads the whole list, and follower lists stay in id order.

## Recommendation

**(a) for the per-person orders, with projection `KEYS_ONLY`, plus (c)'s `EMAIL#` lookup item for 4.9.**
- With `KEYS_ONLY`, an update that leaves the order alone (a read position, a rename) costs no index write, and the second read of a list page is cheap.
- The lookup item is free and strongly consistent, and it follows a pattern already in the code.

## Consequences if accepted

- A stop-list task adds `LocalSecondaryIndexes` and the `lsi1sk` attribute to `template.yaml` before the first deploy.
- `scripts/lib/tableDefinition.ts` (on `epic/serverless`) and its types learn `LocalSecondaryIndexes`, with a test.
- `test/helpers/fakeDynamo.ts` learns `IndexName: 'lsi1'` and its ordering.
- `serverless/4.8` uses the LSI. `serverless/4.9` uses the `EMAIL#` item, kept in step on every profile write and removed with the account. Their cards are rewritten, since they now say "needs a GSI".
- The chat and follow tasks that say "until D1" use the LSI.
- `CLAUDE.md` gets one line stating the rule and links here.

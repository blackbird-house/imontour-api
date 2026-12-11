---
status: proposed
---

# DynamoDB write capacity once chat exists

**Proposed, waiting on the owner.** Nothing in this ADR is decided until the owner picks an option and the status becomes `accepted`. In the chat tasks this question is called **D2**.

## Context

The table runs on provisioned capacity inside the free 25 WCU/25 RCU: dev 5/5, staging 5/5, prod 15/15. That assumes the free allowance is shared by the three projects; whether it applies to each project separately is still unknown.

One short chat message touches 9 items in one transaction (`chat/2`):
- the conversation's metadata
- the message
- its idempotency guard
- two memberships
- two events
- two event-log heads

A transaction costs 2 WCU per item per KB, so one message costs about **18 WCU**, plus index writes if [ADR 0002](0002-dynamodb-sort-orders.md) adds an LSI: about 22 WCU with an LSI, whichever projection, since both memberships change `lsi1sk` on every send.

Burst capacity absorbs single sends, but sustained throughput is low:
- prod (15 WCU): about 0.8 messages a second
- dev (5 WCU): one message every 4 seconds

The existing guardrails (`infra/aws/guardrails.yaml`) already alarm on table read and write throttling and at 80% of capacity. A throttled request probably surfaces as a 500, because `src/adapters/http/errors.ts` has no mapping for it.

Prices are eu-north-1 list prices, read on 2026-12-11:
- provisioned: about $0.51 per WCU a month
- on demand: $0.67 per million writes and $0.1345 per million reads

## Options

**(a) Keep the current shares.**
- Cost: free.
- Rely on the existing throttle alarms.
- Revisit with data: `chat/5` measures the cost of one send (DynamoDB Local reports consumed capacity but never throttles), and sustained behaviour shows only after a real deploy.

**(b) Rebalance the free 25/25 toward prod**, for example dev 3/3, staging 3/3, prod 19/19.
- Cost: free.
- Drawbacks: it buys little headroom, and dev and staging tests may throttle.

**(c) Buy provisioned capacity above the free share.**
- Example: prod at 30 WCU is 15 above its free share, about $7.65 a month.
- That is more than prod's $6 share of the $10 cap.

**(d) On-demand billing for the table, in one environment or all.**
- Cost at 100,000 messages a month:
  - about 1.8 to 2.2 million write units, $1.21 to $1.47
  - today's trip and user traffic adds pennies
- Benefit: no throttling.
- Drawbacks:
  - The bill follows traffic. API Gateway's stage throttling still caps requests per second, and the budget alerts stay.
  - It departs from the `CLAUDE.md` preference for provisioned capacity inside the free tier, so that rule would change with this ADR.

## Recommendation

**(a) now; choose between (b) and (d) for prod once `chat/5` has the measured cost of a send and before chat ships.**
- Chat isn't built, so paying for capacity now buys nothing.
- If prod needs more than 15 WCU, (d) costs less than (c) at launch traffic and never throttles.

## Consequences if accepted

- No change now.
- `chat/5` reports the measured WCU per send in its PR.
- The chat adapters map a throttled request to `503` with `Retry-After`.
- The owner revisits this ADR before the chat epic goes to `develop`, and a new ADR supersedes it if the capacity or billing mode changes.

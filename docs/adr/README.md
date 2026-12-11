# Architecture decision records

An ADR records that a decision was made and why. Files are numbered in order: `0001-slug.md`, `0002-slug.md`. Find the highest number and add one.

## When to write one

Write an ADR only when all three hold:

1. **Hard to reverse.** Changing our minds later costs real effort.
2. **Surprising without context.** A future reader would wonder why we did it this way.
3. **A real trade-off.** There were genuine alternatives, and we chose for specific reasons.

If any of the three is missing, skip it. Easy to reverse decisions get reversed. Obvious ones need no record.

## Format

```md
---
status: accepted
---

# Short title of the decision

One to three sentences: the context, what we decided, and why.
```

`status` is `proposed`, `accepted`, `deprecated`, or `superseded by ADR-NNNN`. Add a **Considered options** or **Consequences** section only when the rejected options or the downstream effects are worth remembering.

## Rules

- ADRs are append-only. To change a decision, write a new ADR and mark the old one superseded.
- `CLAUDE.md` states the rule. The ADR holds the reason. Link to the ADR instead of repeating it.
- When a PRD open question is settled and meets the test above, record it here and link it from the PRD.
- Terms used in ADRs follow [`GLOSSARY.md`](../../GLOSSARY.md).

## Index

Add a row with every new ADR, and update the status here when one is superseded.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-adopt-the-working-agreement.md) | Adopt the working agreement: epic git flow, autopilot with a merge gate, tests per epic | accepted |
| [0002](0002-dynamodb-sort-orders.md) | DynamoDB sort orders: one local secondary index plus lookup items | proposed |
| [0003](0003-dynamodb-write-capacity-for-chat.md) | DynamoDB write capacity once chat exists | proposed |

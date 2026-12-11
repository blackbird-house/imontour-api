/**
 * In-memory stand-in for the DynamoDB Document Client, for adapter tests until DynamoDB Local
 * exists (migration plan Phase 4).
 *
 * It covers only what the adapters under test send, and models the parts that matter for
 * correctness: a transaction applies all its writes or none, `attribute_not_exists(pk)` is checked
 * inside it, and each `send` yields to the event loop first so concurrent callers interleave the
 * way two Lambda invocations would. Every command is recorded in `sent` so tests can assert how
 * the table was read. A Query on GSI1 is answered from the base items (strongly consistent, which
 * the real index is not), so tests that still go through it show the bug, not a missing feature.
 *
 * A Query on the local index `lsi1` is answered like DynamoDB does: only items that set `lsi1sk`
 * are in it, they come back in `lsi1sk` order (ties by `sk`), newest-first when ScanIndexForward is
 * false, and only as keys (pk, sk, lsi1sk: the index is KEYS_ONLY). Its LastEvaluatedKey and
 * ExclusiveStartKey carry those three keys.
 */

import { BatchWriteItemCommand } from '@aws-sdk/client-dynamodb'
import {
  BatchGetCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { unmarshall } from '@aws-sdk/util-dynamodb'
import type { DynamoDb } from '../../src/adapters/dynamo/client.js'

type Item = Record<string, unknown> & { pk: string; sk: string }
type Key = { pk: string; sk: string }

const keyOf = (k: Key) => `${k.pk}\u0000${k.sk}`

class CancelledError extends Error {
  override name = 'TransactionCanceledException'
  constructor(readonly CancellationReasons: { Code: string }[]) {
    super('Transaction cancelled, please refer cancellation reasons for specific reasons')
  }
}

export class FakeDynamo {
  readonly items = new Map<string, Item>()
  /** When set, Query and Scan return at most this many items per call and a LastEvaluatedKey, like the 1 MB page limit. */
  pageSize: number | undefined
  readonly sent: { name: string; input: Record<string, unknown> }[] = []

  /**
   * `maxItemsPerRead` caps how many items one Query reads, like DynamoDB's 1 MB limit: the read
   * stops early and reports LastEvaluatedKey even if the caller's Limit is higher.
   */
  constructor(
    private readonly options: {
      maxItemsPerRead?: number
      /** BatchGetItem reads at most this many keys per call and returns the rest as UnprocessedKeys. */
      maxBatchGetKeys?: number
    } = {},
  ) {}

  /** The fake, typed as the client the adapters take. */
  get client(): DynamoDb {
    return this as unknown as DynamoDb
  }

  get(key: Key): Item | undefined {
    return this.items.get(keyOf(key))
  }

  all(): Item[] {
    return [...this.items.values()]
  }

  async send(command: { input: unknown }): Promise<unknown> {
    // Yield first, like a network call, so two concurrent callers both get past their reads.
    await new Promise((resolve) => setImmediate(resolve))
    const input = command.input as Record<string, unknown>
    this.sent.push({ name: command.constructor.name, input })

    if (command instanceof GetCommand) {
      const item = this.get(input.Key as Key)
      return { Item: item ? structuredClone(item) : undefined }
    }
    if (command instanceof PutCommand) {
      if (input.ConditionExpression === 'attribute_not_exists(pk)' && this.items.has(keyOf(input.Item as Item))) {
        throw Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' })
      }
      this.items.set(keyOf(input.Item as Item), structuredClone(input.Item as Item))
      return {}
    }
    if (command instanceof QueryCommand) {
      const values = input.ExpressionAttributeValues as Record<string, string>
      let items: Item[]
      if (input.IndexName === 'lsi1') return this.queryLsi1(input, values)
      if (input.IndexName === 'GSI1' && input.KeyConditionExpression === 'gsi1pk = :pk AND gsi1sk = :sk') {
        items = this.all().filter((i) => i.gsi1pk === values[':pk'] && i.gsi1sk === values[':sk'])
      } else if (!input.IndexName && input.KeyConditionExpression === 'pk = :pk') {
        items = this.all()
          .filter((i) => i.pk === values[':pk'])
          .sort((a, b) => a.sk.localeCompare(b.sk))
      } else if (!input.IndexName && input.KeyConditionExpression === 'pk = :pk AND begins_with(sk, :prefix)') {
        items = this.all()
          .filter((i) => i.pk === values[':pk'] && i.sk.startsWith(values[':prefix']!))
          .sort((a, b) => a.sk.localeCompare(b.sk))
      } else {
        throw new Error('FakeDynamo: unsupported query')
      }
      // Like DynamoDB: start after ExclusiveStartKey and stop once Limit (or the per-read cap, or pageSize) items
      // are read, then report the key of the last item read as LastEvaluatedKey, even when nothing is
      // left after it (an exact fit still gets one).
      const start = input.ExclusiveStartKey as Key | undefined
      if (start) items = items.filter((i) => i.sk.localeCompare(start.sk) > 0)
      const caps = [input.Limit as number | undefined, this.options.maxItemsPerRead, this.pageSize].filter(
        (n) => n !== undefined,
      )
      const cap = caps.length ? Math.min(...caps) : undefined
      if (cap !== undefined && items.length >= cap) {
        const read = items.slice(0, cap)
        const last = read[read.length - 1]!
        return { Items: read.map((i) => structuredClone(i)), LastEvaluatedKey: { pk: last.pk, sk: last.sk } }
      }
      return { Items: items.map((i) => structuredClone(i)) }
    }
    if (command instanceof ScanCommand) {
      // Only the admin export's filters: `pk = :pk`, and `sk = :sk AND email = :email`.
      const values = input.ExpressionAttributeValues as Record<string, string>
      const match: Record<string, (i: Item) => boolean> = {
        'pk = :pk': (i) => i.pk === values[':pk'],
        'sk = :sk AND email = :email': (i) => i.sk === values[':sk'] && i.email === values[':email'],
      }
      const filter = match[input.FilterExpression as string]
      if (!filter) throw new Error('FakeDynamo: unsupported scan')
      // The filter runs after the page is read, so a page can come back empty with more to follow.
      const { page, lastKey } = this.paged(this.all(), input.ExclusiveStartKey as Key | undefined)
      return { Items: page.filter(filter).map((i) => structuredClone(i)), LastEvaluatedKey: lastKey }
    }
    if (command instanceof UpdateCommand) return this.update(input)
    if (command instanceof BatchGetCommand) {
      const requests = input.RequestItems as Record<string, { Keys: Key[] }>
      const responses: Record<string, Item[]> = {}
      const unprocessed: Record<string, { Keys: Key[] }> = {}
      for (const [table, { Keys }] of Object.entries(requests)) {
        const cap = this.options.maxBatchGetKeys ?? Keys.length
        // Missing keys are simply absent from the response, as in DynamoDB.
        responses[table] = Keys.slice(0, cap).flatMap((k) => {
          const item = this.get(k)
          return item ? [structuredClone(item)] : []
        })
        if (Keys.length > cap) unprocessed[table] = { Keys: Keys.slice(cap) }
      }
      return { Responses: responses, UnprocessedKeys: unprocessed }
    }
    if (command instanceof TransactWriteCommand) return this.transact(input)
    if (command instanceof BatchWriteItemCommand) {
      const requests = Object.values(input.RequestItems as Record<string, { DeleteRequest?: { Key: never } }[]>)
      for (const r of requests.flat()) {
        if (!r.DeleteRequest) throw new Error('FakeDynamo: only DeleteRequest is supported')
        this.items.delete(keyOf(unmarshall(r.DeleteRequest.Key) as Key))
      }
      return { UnprocessedItems: {} }
    }
    throw new Error(`FakeDynamo: unsupported command ${command.constructor.name}`)
  }

  /** Query on the KEYS_ONLY local index lsi1 (pk, lsi1sk); sk breaks ties, as the base key does in a real index. */
  private queryLsi1(input: Record<string, unknown>, values: Record<string, string>) {
    const expression = input.KeyConditionExpression
    const prefixed = expression === 'pk = :pk AND begins_with(lsi1sk, :prefix)'
    if (!prefixed && expression !== 'pk = :pk') throw new Error('FakeDynamo: unsupported lsi1 query')
    type Entry = { pk: string; sk: string; lsi1sk: string }
    const order = (a: Entry, b: Entry) => a.lsi1sk.localeCompare(b.lsi1sk) || a.sk.localeCompare(b.sk)
    let entries: Entry[] = this.all()
      .filter((i) => i.pk === values[':pk'] && typeof i.lsi1sk === 'string')
      .filter((i) => !prefixed || (i.lsi1sk as string).startsWith(values[':prefix']!))
      .map((i) => ({ pk: i.pk, sk: i.sk, lsi1sk: i.lsi1sk as string }))
      .sort(order)
    if (input.ScanIndexForward === false) entries.reverse()
    const start = input.ExclusiveStartKey as Entry | undefined
    if (start) {
      const sign = input.ScanIndexForward === false ? -1 : 1
      entries = entries.filter((e) => order(e, start) * sign > 0)
    }
    const caps = [input.Limit as number | undefined, this.options.maxItemsPerRead, this.pageSize].filter(
      (n) => n !== undefined,
    )
    const cap = caps.length ? Math.min(...caps) : undefined
    if (cap !== undefined && entries.length >= cap) {
      const read = entries.slice(0, cap)
      return { Items: read, LastEvaluatedKey: { ...read[read.length - 1]! } }
    }
    return { Items: entries }
  }

  private paged(items: Item[], startKey: Key | undefined) {
    const from = startKey ? items.findIndex((i) => keyOf(i) === keyOf(startKey)) + 1 : 0
    if (!this.pageSize) return { page: items.slice(from), lastKey: undefined }
    const page = items.slice(from, from + this.pageSize)
    const more = from + this.pageSize < items.length
    return { page, lastKey: more ? { pk: page.at(-1)!.pk, sk: page.at(-1)!.sk } : undefined }
  }

  /**
   * UpdateItem for the trip repository's expressions: `SET a = :v, b = b + :v, ...` and a condition of
   * `attribute_exists(pk)` with an optional `AND <attr> = :v`. Returns the new item for ReturnValues ALL_NEW.
   */
  private update(input: Record<string, unknown>) {
    const key = input.Key as Key
    const names = (input.ExpressionAttributeNames ?? {}) as Record<string, string>
    const values = (input.ExpressionAttributeValues ?? {}) as Record<string, unknown>
    const attr = (token: string) => names[token] ?? token
    const item = this.get(key)
    for (const clause of ((input.ConditionExpression as string | undefined) ?? '').split(' AND ').filter(Boolean)) {
      const equals = /^(#?\w+) = (:\w+)$/.exec(clause)
      const ok =
        clause === 'attribute_exists(pk)'
          ? item !== undefined
          : equals
            ? item !== undefined && item[attr(equals[1]!)] === values[equals[2]!]
            : (() => {
                throw new Error(`FakeDynamo: unsupported condition ${clause}`)
              })()
      if (!ok) {
        throw Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' })
      }
    }
    const expression = input.UpdateExpression as string
    if (!expression.startsWith('SET ')) throw new Error(`FakeDynamo: unsupported update ${expression}`)
    const next: Item = structuredClone(item ?? { ...key })
    for (const assignment of expression.slice(4).split(', ')) {
      const [, lhs, rhs] = /^(#?\w+) = (.+)$/.exec(assignment) ?? []
      const add = /^(#?\w+) \+ (:\w+)$/.exec(rhs ?? '')
      if (!lhs || !rhs) throw new Error(`FakeDynamo: unsupported update ${assignment}`)
      next[attr(lhs)] = add
        ? ((next[attr(add[1]!)] as number) ?? 0) + (values[add[2]!] as number)
        : structuredClone(values[rhs])
    }
    this.items.set(keyOf(next), next)
    return input.ReturnValues === 'ALL_NEW' ? { Attributes: structuredClone(next) } : {}
  }

  private transact(input: Record<string, unknown>) {
    type Op = { Put?: { Item: Item; ConditionExpression?: string }; Delete?: { Key: Key } }
    const ops = input.TransactItems as Op[]
    const reasons = ops.map((op) => {
      const condition = op.Put?.ConditionExpression
      if (!condition) return { Code: 'None' }
      if (condition !== 'attribute_not_exists(pk)') throw new Error(`FakeDynamo: unsupported condition ${condition}`)
      return this.items.has(keyOf(op.Put!.Item)) ? { Code: 'ConditionalCheckFailed' } : { Code: 'None' }
    })
    if (reasons.some((r) => r.Code !== 'None')) throw new CancelledError(reasons)
    for (const op of ops) {
      if (op.Put) this.items.set(keyOf(op.Put.Item), structuredClone(op.Put.Item))
      else if (op.Delete) this.items.delete(keyOf(op.Delete.Key))
      else throw new Error('FakeDynamo: unsupported transaction item')
    }
    return {}
  }
}

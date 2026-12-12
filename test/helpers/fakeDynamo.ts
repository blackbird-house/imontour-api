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
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { unmarshall } from '@aws-sdk/util-dynamodb'
import type { DynamoDb } from '../../src/adapters/dynamo/client.js'
import { applyUpdate, evaluateCondition } from './dynamoExpressions.js'

type Item = Record<string, unknown> & { pk: string; sk: string }
type Key = { pk: string; sk: string }

const keyOf = (k: Key) => `${k.pk}\u0000${k.sk}`

type Expr = {
  ConditionExpression?: string
  ExpressionAttributeNames?: Record<string, string>
  ExpressionAttributeValues?: Record<string, unknown>
}

const conditionFailed = () =>
  Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' })

/** Roughly what DynamoDB would charge, so pacing code has something to count: reads per item, writes 1 each. */
function consumed(input: Record<string, unknown>, read: number, write: number) {
  if (!input.ReturnConsumedCapacity) return {}
  const units = read + write
  return {
    ConsumedCapacity: {
      TableName: input.TableName,
      CapacityUnits: units,
      ReadCapacityUnits: read || undefined,
      WriteCapacityUnits: write || undefined,
    },
  }
}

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
      return { Item: item ? structuredClone(item) : undefined, ...consumed(input, input.ConsistentRead ? 1 : 0.5, 0) }
    }
    if (command instanceof PutCommand) {
      if (!this.meets(input as Expr, this.get(input.Item as Item))) throw conditionFailed()
      this.items.set(keyOf(input.Item as Item), structuredClone(input.Item as Item))
      return consumed(input, 0, 1)
    }
    if (command instanceof UpdateCommand) {
      const key = input.Key as Key
      const existing = this.get(key)
      if (!this.meets(input as Expr, existing)) throw conditionFailed()
      const updated = this.updated(input, existing)
      this.items.set(keyOf(key), updated)
      return {
        ...(input.ReturnValues === 'ALL_NEW' ? { Attributes: structuredClone(updated) } : {}),
        ...consumed(input, 0, 1),
      }
    }
    if (command instanceof DeleteCommand) {
      const key = input.Key as Key
      if (!this.meets(input as Expr, this.get(key))) throw conditionFailed()
      this.items.delete(keyOf(key))
      return consumed(input, 0, 1)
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
      } else if (!input.IndexName && input.KeyConditionExpression === 'pk = :pk AND sk BETWEEN :from AND :to') {
        items = this.all()
          .filter((i) => i.pk === values[':pk'] && i.sk >= values[':from']! && i.sk <= values[':to']!)
          .sort((a, b) => a.sk.localeCompare(b.sk))
      } else {
        throw new Error('FakeDynamo: unsupported query')
      }
      const readUnits = (n: number) => consumed(input, Math.max(0.5, n * 0.5) * (input.ConsistentRead ? 2 : 1), 0)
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
        return {
          Items: read.map((i) => structuredClone(i)),
          LastEvaluatedKey: { pk: last.pk, sk: last.sk },
          ...readUnits(read.length),
        }
      }
      return { Items: items.map((i) => structuredClone(i)), ...readUnits(items.length) }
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

  private meets(expr: Expr, item: Item | undefined): boolean {
    if (!expr.ConditionExpression) return true
    return evaluateCondition(
      expr.ConditionExpression,
      item,
      expr.ExpressionAttributeNames,
      expr.ExpressionAttributeValues,
    )
  }

  private updated(input: Record<string, unknown>, existing: Item | undefined): Item {
    const key = input.Key as Key
    return applyUpdate(
      input.UpdateExpression as string,
      existing ?? { pk: key.pk, sk: key.sk },
      input.ExpressionAttributeNames as Record<string, string> | undefined,
      input.ExpressionAttributeValues as Record<string, unknown> | undefined,
    ) as Item
  }

  private transact(input: Record<string, unknown>) {
    type Op = {
      Put?: Expr & { Item: Item }
      Delete?: Expr & { Key: Key }
      Update?: Expr & { Key: Key; UpdateExpression: string }
      ConditionCheck?: Expr & { Key: Key }
    }
    const ops = input.TransactItems as Op[]
    const reasons = ops.map((op) => {
      const target = op.Put ?? op.Delete ?? op.Update ?? op.ConditionCheck
      if (!target) throw new Error('FakeDynamo: unsupported transaction item')
      const key = op.Put ? op.Put.Item : (target as { Key: Key }).Key
      return this.meets(target, this.get(key)) ? { Code: 'None' } : { Code: 'ConditionalCheckFailed' }
    })
    if (reasons.some((r) => r.Code !== 'None')) throw new CancelledError(reasons)
    for (const op of ops) {
      if (op.Put) this.items.set(keyOf(op.Put.Item), structuredClone(op.Put.Item))
      else if (op.Delete) this.items.delete(keyOf(op.Delete.Key))
      else if (op.Update)
        this.items.set(keyOf(op.Update.Key), this.updated(op.Update as never, this.get(op.Update.Key)))
    }
    if (!input.ReturnConsumedCapacity) return {}
    return {
      ConsumedCapacity: [{ TableName: 'table', CapacityUnits: ops.length * 2, WriteCapacityUnits: ops.length * 2 }],
    }
  }
}

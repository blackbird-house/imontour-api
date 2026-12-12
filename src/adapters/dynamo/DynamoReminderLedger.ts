/**
 * DynamoDB adapter for the ReminderLedger port (docs/push/decisions.md, decision 2). Single table, no index:
 *
 *   pk=USER#<userId>        sk=REMINDER#<reminderId>        ledger row: what to send and its state;
 *                                                           expiresAt = due + 30 days
 *   pk=DUE#<UTC hour>       sk=<dueAt ISO>#<userId>#<id>    due pointer, written and deleted with its pending row;
 *                                                           expiresAt = due + 1 day
 *   pk=RESCHEDULE           sk=USER#<userId>                reschedule mark, with markedAt; expiresAt = 7 days
 *
 * `expiresAt` is the table's TTL attribute (epoch seconds). The tick gives it a `meteredDynamo` client, so its
 * pacer counts what every call costs.
 */

import { randomUUID } from 'node:crypto'
import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { ConsumedCapacity } from '@aws-sdk/client-dynamodb'
import type {
  ClaimResult,
  DuePointer,
  LedgerRow,
  ReminderLedger,
  RescheduleMark,
  UserReminderSources,
} from '../../application/push/ReminderLedger.js'
import type { Clock } from '../../application/ports/Clock.js'
import {
  LEDGER_RETENTION_MS,
  reminderSettings,
  type Preferences,
  type ReminderDevice,
  type ReminderTrip,
} from '../../domain/push/Reminder.js'
import type { Destination } from '../../domain/trips/Trip.js'
import { systemClock } from '../system/systemClock.js'
import { isExpired, tableKeys, type DynamoDb } from './client.js'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const POINTER_RETENTION_MS = DAY_MS
const MARK_RETENTION_MS = 7 * DAY_MS

export const RESCHEDULE_PK = 'RESCHEDULE'
const reminderSk = (id: string) => `REMINDER#${id}`
const duePk = (dueAt: Date) => `DUE#${dueAt.toISOString().slice(0, 13)}`
const dueSk = (p: DuePointer) => `${p.dueAt.toISOString()}#${p.userId}#${p.reminderId}`
const epochSeconds = (ms: number) => Math.floor(ms / 1000)

/**
 * The reschedule mark for `userId`, as one item. Other adapters put it in their own transactions (the device
 * upsert), so a change and its mark are written together.
 */
export function rescheduleMarkItem(userId: string, now: Date) {
  return {
    pk: RESCHEDULE_PK,
    sk: tableKeys.userPk(userId),
    userId,
    // Unique per mark, and ordered by time, so a mark made after a reschedule read is never cleared by it.
    markedAt: `${now.toISOString()}#${randomUUID()}`,
    expiresAt: epochSeconds(now.getTime() + MARK_RETENTION_MS),
  }
}

type RowItem = {
  pk: string
  sk: string
  reminderId: string
  installId: string
  tripId: string
  destinationId: string
  kind: LedgerRow['kind']
  localDate: string
  dueAt: string
  locArgs: string[]
  state: LedgerRow['state']
  leaseUntil?: string
  expiresAt: number
}

const toRow = (i: RowItem): LedgerRow => ({
  reminderId: i.reminderId,
  installId: i.installId,
  tripId: i.tripId,
  destinationId: i.destinationId,
  kind: i.kind,
  localDate: i.localDate,
  dueAt: new Date(i.dueAt),
  locArgs: i.locArgs,
  state: i.state,
})

const isCancelled = (err: unknown) => (err as { name?: string }).name === 'TransactionCanceledException'
const isConditionFailed = (err: unknown) => (err as { name?: string }).name === 'ConditionalCheckFailedException'
/**
 * A transaction cancelled only because a condition did not hold. A cancel for a throttle, a conflict or capacity
 * is not that: it is thrown, so the work is retried (the reschedule mark stays) rather than silently lost.
 */
const onlyConditionsFailed = (err: unknown) => {
  if (!isCancelled(err)) return false
  const codes = ((err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? []).map((r) => r.Code)
  return codes.includes('ConditionalCheckFailed') && codes.every((c) => c === 'None' || c === 'ConditionalCheckFailed')
}

export type ConsumedUnits = { read: number; write: number }

const READ_COMMANDS = new Set(['GetCommand', 'QueryCommand', 'ScanCommand', 'BatchGetCommand'])

/**
 * The client, reporting what each call costs: every command asks for its consumed capacity and `onConsumed` gets
 * it (the push tick's pacer counts it). A refused conditional write still costs a write, so it is counted as one.
 */
export function meteredDynamo(db: DynamoDb, onConsumed: (units: ConsumedUnits) => void): DynamoDb {
  const send = async (command: { input: object; constructor: { name: string } }, ...rest: unknown[]) => {
    ;(command.input as { ReturnConsumedCapacity?: string }).ReturnConsumedCapacity = 'TOTAL'
    try {
      const out = (await (db.send as (...args: unknown[]) => Promise<unknown>)(command, ...rest)) as {
        ConsumedCapacity?: ConsumedCapacity | ConsumedCapacity[]
      }
      const all = out.ConsumedCapacity === undefined ? [] : [out.ConsumedCapacity].flat()
      const read = all.reduce((n, c) => n + (c.ReadCapacityUnits ?? 0), 0)
      const write = all.reduce((n, c) => n + (c.WriteCapacityUnits ?? 0), 0)
      const total = all.reduce((n, c) => n + (c.CapacityUnits ?? 0), 0)
      if (read + write > 0) onConsumed({ read, write })
      else if (total > 0)
        onConsumed(READ_COMMANDS.has(command.constructor.name) ? { read: total, write: 0 } : { read: 0, write: total })
      return out
    } catch (err) {
      if (isConditionFailed(err) || isCancelled(err)) onConsumed({ read: 0, write: 1 })
      throw err
    }
  }
  return new Proxy(db, { get: (target, prop) => (prop === 'send' ? send : Reflect.get(target, prop)) })
}

export class DynamoReminderLedger implements ReminderLedger {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
    private readonly options: { clock?: Clock } = {},
  ) {}

  private get clock(): Clock {
    return this.options.clock ?? systemClock
  }

  private async send<T>(command: { input: object }): Promise<T> {
    return (await this.db.send(command as never)) as unknown as T
  }

  async mark(userIds: string[]): Promise<void> {
    const now = this.clock.now()
    for (const userId of new Set(userIds)) {
      await this.send(new PutCommand({ TableName: this.tableName, Item: rescheduleMarkItem(userId, now) }))
    }
  }

  async marked(limit: number): Promise<RescheduleMark[]> {
    const out = await this.send<{ Items?: { userId: string; markedAt: string }[] }>(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': RESCHEDULE_PK },
        ProjectionExpression: 'userId, markedAt',
        ConsistentRead: true,
        Limit: limit,
      }),
    )
    return (out.Items ?? []).map((i) => ({ userId: i.userId, markedAt: i.markedAt }))
  }

  async loadUser(userId: string): Promise<UserReminderSources> {
    const now = this.clock.now()
    const trips: ReminderTrip[] = []
    const devices: ReminderDevice[] = []
    const rows: LedgerRow[] = []
    let startKey: Record<string, unknown> | undefined
    do {
      const page = await this.send<{ Items?: Record<string, unknown>[]; LastEvaluatedKey?: Record<string, unknown> }>(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': tableKeys.userPk(userId) },
          // Only what the reminder rules read: no profile, no identity, no trip names or places beyond the name.
          ProjectionExpression:
            'sk, tripId, destinations, installId, timeZone, apnsToken, preferences, expiresAt, ' +
            'reminderId, destinationId, #kind, localDate, dueAt, locArgs, #state',
          ExpressionAttributeNames: { '#state': 'state', '#kind': 'kind' },
          ConsistentRead: true,
          ExclusiveStartKey: startKey,
        }),
      )
      for (const item of page.Items ?? []) {
        const sk = item.sk as string
        if (sk.startsWith('TRIP#')) {
          trips.push({
            id: item.tripId as string,
            destinations: ((item.destinations as Destination[] | undefined) ?? []).map((d) => ({
              id: d.id,
              name: d.rawInput.trim() || d.place.displayName,
              startDay: d.timing.startDay ?? null,
              isPlaceholder: d.timing.isPlaceholder,
            })),
          })
        } else if (sk.startsWith('DEVICE#')) {
          // Past its 90-day retention: gone for us, even before TTL deletes it.
          if (isExpired(item, now)) continue
          devices.push({
            installId: item.installId as string,
            timeZone: item.timeZone as string,
            hasToken: typeof item.apnsToken === 'string' && item.apnsToken !== '',
            ...reminderSettings((item.preferences as Preferences | undefined) ?? {}),
          })
        } else if (sk.startsWith('REMINDER#')) {
          rows.push(toRow(item as RowItem))
        }
      }
      startKey = page.LastEvaluatedKey
    } while (startKey)
    return { trips, devices, rows }
  }

  async add(userId: string, row: Omit<LedgerRow, 'state'>): Promise<void> {
    const pointer = { userId, reminderId: row.reminderId, dueAt: row.dueAt }
    const item: RowItem = {
      pk: tableKeys.userPk(userId),
      sk: reminderSk(row.reminderId),
      ...row,
      dueAt: row.dueAt.toISOString(),
      state: 'pending',
      expiresAt: epochSeconds(row.dueAt.getTime() + LEDGER_RETENTION_MS),
    }
    try {
      await this.send(
        new TransactWriteCommand({
          TransactItems: [
            // A row in any state blocks the add, so a reminder already sent or skipped is never made again.
            { Put: { TableName: this.tableName, Item: item, ConditionExpression: 'attribute_not_exists(pk)' } },
            { Put: { TableName: this.tableName, Item: this.pointerItem(pointer) } },
            // Only for a live account: account deletion removes the profile last, so nothing (and no
            // destination name) is written back into a deleted user's partition.
            {
              ConditionCheck: {
                TableName: this.tableName,
                Key: { pk: tableKeys.userPk(userId), sk: tableKeys.profileSk() },
                ConditionExpression: 'attribute_exists(pk)',
              },
            },
          ],
        }),
      )
    } catch (err) {
      if (!onlyConditionsFailed(err)) throw err
    }
  }

  async move(userId: string, reminderId: string, from: Date, to: Date): Promise<boolean> {
    try {
      await this.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.tableName,
                Key: { pk: tableKeys.userPk(userId), sk: reminderSk(reminderId) },
                UpdateExpression: 'SET dueAt = :to, expiresAt = :exp',
                ConditionExpression: '#state = :pending AND dueAt = :from',
                ExpressionAttributeNames: { '#state': 'state' },
                ExpressionAttributeValues: {
                  ':to': to.toISOString(),
                  ':from': from.toISOString(),
                  ':pending': 'pending',
                  ':exp': epochSeconds(to.getTime() + LEDGER_RETENTION_MS),
                },
              },
            },
            { Delete: { TableName: this.tableName, Key: this.pointerKey({ userId, reminderId, dueAt: from }) } },
            { Put: { TableName: this.tableName, Item: this.pointerItem({ userId, reminderId, dueAt: to }) } },
          ],
        }),
      )
      return true
    } catch (err) {
      if (onlyConditionsFailed(err)) return false
      throw err
    }
  }

  async drop(userId: string, reminderId: string, dueAt: Date): Promise<boolean> {
    try {
      await this.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: this.tableName,
                Key: { pk: tableKeys.userPk(userId), sk: reminderSk(reminderId) },
                ConditionExpression: '#state = :pending',
                ExpressionAttributeNames: { '#state': 'state' },
                ExpressionAttributeValues: { ':pending': 'pending' },
              },
            },
            { Delete: { TableName: this.tableName, Key: this.pointerKey({ userId, reminderId, dueAt }) } },
          ],
        }),
      )
      return true
    } catch (err) {
      if (onlyConditionsFailed(err)) return false
      throw err
    }
  }

  async clearMark(mark: RescheduleMark): Promise<void> {
    try {
      await this.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: { pk: RESCHEDULE_PK, sk: tableKeys.userPk(mark.userId) },
          ConditionExpression: 'markedAt = :m',
          ExpressionAttributeValues: { ':m': mark.markedAt },
        }),
      )
    } catch (err) {
      // Marked again since we read it: leave the new mark for the next pass.
      if (!isConditionFailed(err)) throw err
    }
  }

  async due(from: Date, to: Date): Promise<DuePointer[]> {
    const pointers: DuePointer[] = []
    for (let hour = Math.floor(from.getTime() / HOUR_MS) * HOUR_MS; hour <= to.getTime(); hour += HOUR_MS) {
      let startKey: Record<string, unknown> | undefined
      do {
        const page = await this.send<{
          Items?: { userId: string; reminderId: string; dueAt: string }[]
          LastEvaluatedKey?: Record<string, unknown>
        }>(
          new QueryCommand({
            TableName: this.tableName,
            KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
            ExpressionAttributeValues: {
              ':pk': duePk(new Date(hour)),
              ':from': from.toISOString(),
              // Every sk at `to` sorts before `to` + '$' ('#' < '$').
              ':to': `${to.toISOString()}$`,
            },
            ProjectionExpression: 'userId, reminderId, dueAt',
            ExclusiveStartKey: startKey,
          }),
        )
        for (const i of page.Items ?? []) {
          pointers.push({ userId: i.userId, reminderId: i.reminderId, dueAt: new Date(i.dueAt) })
        }
        startKey = page.LastEvaluatedKey
      } while (startKey)
    }
    return pointers.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())
  }

  async claim(pointer: DuePointer, now: Date, leaseUntil: Date): Promise<ClaimResult> {
    const key = this.rowKey(pointer)
    try {
      const out = await this.send<{ Attributes?: RowItem }>(
        new UpdateCommand({
          TableName: this.tableName,
          Key: key,
          UpdateExpression: 'SET #state = :sending, leaseUntil = :lease',
          ConditionExpression:
            // dueAt: a pointer read just after a move (the due query is eventually consistent) never sends early.
            'attribute_exists(pk) AND dueAt = :due AND (#state = :pending OR (#state = :sending AND leaseUntil < :now))',
          ExpressionAttributeNames: { '#state': 'state' },
          ExpressionAttributeValues: {
            ':sending': 'sending',
            ':pending': 'pending',
            ':lease': leaseUntil.toISOString(),
            ':now': now.toISOString(),
            ':due': pointer.dueAt.toISOString(),
          },
          ReturnValues: 'ALL_NEW',
        }),
      )
      return { kind: 'claimed', row: toRow(out.Attributes!) }
    } catch (err) {
      if (!isConditionFailed(err)) throw err
    }
    const { Item } = await this.send<{ Item?: RowItem }>(
      new GetCommand({ TableName: this.tableName, Key: key, ConsistentRead: true }),
    )
    // No row, or a row now due at another time (its own pointer is elsewhere): this pointer is stale.
    if (!Item || Item.dueAt !== pointer.dueAt.toISOString()) return { kind: 'missing' }
    return Item.state === 'sent' || Item.state === 'skipped' ? { kind: 'finished' } : { kind: 'taken' }
  }

  async finish(pointer: DuePointer, state: 'sent' | 'skipped'): Promise<void> {
    try {
      await this.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.tableName,
                Key: this.rowKey(pointer),
                UpdateExpression: 'SET #state = :state REMOVE leaseUntil',
                // Only our claim: never recreate a row the account deletion removed while we were sending, and
                // never overwrite one another tick took over after our lease ran out.
                ConditionExpression: '#state = :sending',
                ExpressionAttributeNames: { '#state': 'state' },
                ExpressionAttributeValues: { ':state': state, ':sending': 'sending' },
              },
            },
            { Delete: { TableName: this.tableName, Key: this.pointerKey(pointer) } },
          ],
        }),
      )
    } catch (err) {
      if (!onlyConditionsFailed(err)) throw err
      // Not our claim any more. Drop the pointer only if nothing is left to send through it.
      const { Item } = await this.send<{ Item?: RowItem }>(
        new GetCommand({ TableName: this.tableName, Key: this.rowKey(pointer), ConsistentRead: true }),
      )
      if (!Item || Item.state === 'sent' || Item.state === 'skipped') await this.deletePointer(pointer)
    }
  }

  async release(pointer: DuePointer): Promise<void> {
    try {
      await this.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: this.rowKey(pointer),
          UpdateExpression: 'SET #state = :pending REMOVE leaseUntil',
          ConditionExpression: '#state = :sending',
          ExpressionAttributeNames: { '#state': 'state' },
          ExpressionAttributeValues: { ':pending': 'pending', ':sending': 'sending' },
        }),
      )
    } catch (err) {
      if (!isConditionFailed(err)) throw err
    }
  }

  async deletePointer(pointer: DuePointer): Promise<void> {
    await this.send(new DeleteCommand({ TableName: this.tableName, Key: this.pointerKey(pointer) }))
  }

  private rowKey(p: Pick<DuePointer, 'userId' | 'reminderId'>) {
    return { pk: tableKeys.userPk(p.userId), sk: reminderSk(p.reminderId) }
  }

  private pointerKey(p: DuePointer) {
    return { pk: duePk(p.dueAt), sk: dueSk(p) }
  }

  private pointerItem(p: DuePointer) {
    return {
      ...this.pointerKey(p),
      userId: p.userId,
      reminderId: p.reminderId,
      dueAt: p.dueAt.toISOString(),
      expiresAt: epochSeconds(p.dueAt.getTime() + POINTER_RETENTION_MS),
    }
  }
}

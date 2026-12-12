/**
 * DynamoDB adapter for DeviceRepository.
 *
 * Items:
 *   pk=USER#<userId>       sk=DEVICE#<installId>  the device record, in its owner's partition
 *   pk=INSTALL#<installId> sk=OWNER               which user holds this install, so a re-register by
 *                                                 another account can find and move the record
 *
 * Both carry `expiresAt` (epoch seconds), 90 days after the last upsert: the table's TTL removes a device not seen
 * for that long, typically within a few days, and every read here treats an item past it as gone.
 *
 * A device with `preferences.announcements` true also has its announcement audience item (see
 * DynamoAnnouncementStore), with the same `expiresAt`, written and removed in the same transaction.
 *
 * Writes that touch both go through one transaction, with the owner item as an optimistic lock. Each write also puts
 * the reschedule mark of every user it affects (pk=RESCHEDULE, see DynamoReminderLedger) in that transaction, so the
 * push tick recomputes their reminders.
 */

import { GetCommand, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import {
  DEVICE_RETENTION_MS,
  MAX_DEVICES_PER_USER,
  type Device,
  type DeviceInput,
} from '../../domain/devices/Device.js'
import type { DeviceRepository } from '../../application/devices/DeviceRepository.js'
import type { PushTarget } from '../../domain/devices/Push.js'
import type { Clock } from '../../application/ports/Clock.js'
import { systemClock } from '../system/systemClock.js'
import { isExpired, tableKeys, type DynamoDb } from './client.js'
import { audienceItem, audienceKey } from './DynamoAnnouncementStore.js'
import { rescheduleMarkItem } from './DynamoReminderLedger.js'

type DeviceItem = DeviceInput & {
  pk: string
  sk: string
  userId: string
  installId: string
  createdAt: string
  updatedAt: string
  /** TTL, epoch seconds. Missing on items written before retention: those never expire until upserted again. */
  expiresAt?: number
}

type OwnerItem = { pk: string; sk: string; userId: string; expiresAt?: number }

/** Retries when another request changed the same install between our read and our write. */
const MAX_ATTEMPTS = 3

const isCancelled = (err: unknown) => (err as { name?: string }).name === 'TransactionCanceledException'

export function toDevice(item: DeviceItem): Device {
  return {
    apnsToken: item.apnsToken,
    bundleId: item.bundleId,
    apnsEnvironment: item.apnsEnvironment,
    platform: item.platform,
    appVersion: item.appVersion,
    locale: item.locale,
    timeZone: item.timeZone,
    lastActiveAt: item.lastActiveAt,
    preferences: item.preferences,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  }
}

export class DynamoDeviceRepository implements DeviceRepository {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
    /** Stamps `createdAt` and `updatedAt`; the system clock by default. */
    private readonly clock: Clock = systemClock,
  ) {}

  async upsert(userId: string, installId: string, input: DeviceInput): Promise<Device> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.tryUpsert(userId, installId, input)
      } catch (err) {
        if (!isCancelled(err) || attempt >= MAX_ATTEMPTS) throw err
      }
    }
  }

  async remove(userId: string, installId: string, ifToken?: string): Promise<void> {
    // An expired device that TTL has not deleted yet is still stored, so it is deleted here like any other.
    const device = this.deviceKey(userId, installId)
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: this.tableName,
                Key: device,
                ConditionExpression:
                  ifToken === undefined ? 'attribute_exists(pk)' : 'attribute_exists(pk) AND apnsToken = :token',
                ...(ifToken === undefined ? {} : { ExpressionAttributeValues: { ':token': ifToken } }),
              },
            },
            {
              Delete: {
                TableName: this.tableName,
                Key: this.ownerKey(installId),
                ConditionExpression: 'attribute_not_exists(pk) OR userId = :user',
                ExpressionAttributeValues: { ':user': userId },
              },
            },
            { Put: { TableName: this.tableName, Item: rescheduleMarkItem(userId, this.clock.now()) } },
            { Delete: { TableName: this.tableName, Key: audienceKey(installId) } },
          ],
        }),
      )
    } catch (err) {
      // Not this user's device, already gone, or re-registered with a fresh token: nothing to delete.
      if (!isCancelled(err)) throw err
    }
  }

  async getPushTarget(userId: string, installId: string): Promise<PushTarget | null> {
    return (await this.get(userId, installId))?.target ?? null
  }

  async get(userId: string, installId: string): Promise<{ device: Device; target: PushTarget } | null> {
    const { Item } = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: this.deviceKey(userId, installId), ConsistentRead: true }),
    )
    if (!Item || isExpired(Item, this.clock.now())) return null
    const item = Item as DeviceItem
    return {
      device: toDevice(item),
      target: { token: item.apnsToken, environment: item.apnsEnvironment, topic: item.bundleId },
    }
  }

  private async tryUpsert(userId: string, installId: string, input: DeviceInput): Promise<Device> {
    const nowDate = this.clock.now()
    const now = nowDate.toISOString()
    const expiresAt = Math.floor((nowDate.getTime() + DEVICE_RETENTION_MS) / 1000)
    const ownerKey = this.ownerKey(installId)
    const { Item: owner } = await this.db.send(
      new GetCommand({ TableName: this.tableName, Key: ownerKey, ConsistentRead: true }),
    )
    const previousOwner = (owner as OwnerItem | undefined)?.userId

    // Keep createdAt across updates and across a move to another account, like a single row would; an expired
    // record is gone, so an install back after it starts afresh. (The owner item, expired or not, still guards
    // the write below: until TTL deletes it, it exists.)
    const previousItem = previousOwner
      ? ((
          await this.db.send(
            new GetCommand({
              TableName: this.tableName,
              Key: this.deviceKey(previousOwner, installId),
              ConsistentRead: true,
            }),
          )
        ).Item as DeviceItem | undefined)
      : undefined
    const previous = previousItem && !isExpired(previousItem, nowDate) ? previousItem : undefined

    const item: DeviceItem = {
      ...this.deviceKey(userId, installId),
      userId,
      installId,
      ...input,
      lastActiveAt: new Date(input.lastActiveAt).toISOString(),
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      expiresAt,
    }

    const transactItems: NonNullable<ConstructorParameters<typeof TransactWriteCommand>[0]['TransactItems']> = [
      {
        Put: {
          TableName: this.tableName,
          Item: { ...ownerKey, userId, expiresAt } satisfies OwnerItem,
          ConditionExpression: previousOwner ? 'userId = :previous' : 'attribute_not_exists(pk)',
          ...(previousOwner ? { ExpressionAttributeValues: { ':previous': previousOwner } } : {}),
        },
      },
      { Put: { TableName: this.tableName, Item: item } },
    ]
    transactItems.push({ Put: { TableName: this.tableName, Item: rescheduleMarkItem(userId, this.clock.now()) } })
    if (input.preferences.announcements === true) {
      const member = {
        installId,
        userId,
        platform: input.platform,
        appVersion: input.appVersion,
        locale: input.locale,
      }
      transactItems.push({ Put: { TableName: this.tableName, Item: audienceItem(member, expiresAt) } })
    } else if (previousItem?.preferences.announcements === true) {
      transactItems.push({ Delete: { TableName: this.tableName, Key: audienceKey(installId) } })
    }
    if (previousOwner && previousOwner !== userId) {
      transactItems.push({ Delete: { TableName: this.tableName, Key: this.deviceKey(previousOwner, installId) } })
      transactItems.push({
        Put: { TableName: this.tableName, Item: rescheduleMarkItem(previousOwner, this.clock.now()) },
      })
    }
    for (const stale of await this.overflow(userId, installId)) {
      transactItems.push({ Delete: { TableName: this.tableName, Key: this.deviceKey(userId, stale) } })
      transactItems.push({ Delete: { TableName: this.tableName, Key: audienceKey(stale) } })
    }

    await this.db.send(new TransactWriteCommand({ TransactItems: transactItems }))
    return toDevice(item)
  }

  /** The user's other live installs beyond the cap, least recently active first to go (expired ones don't count). */
  private async overflow(userId: string, keep: string): Promise<string[]> {
    const now = this.clock.now()
    const others: Pick<DeviceItem, 'installId' | 'lastActiveAt' | 'updatedAt' | 'expiresAt'>[] = []
    let startKey: Record<string, unknown> | undefined
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
          ExpressionAttributeValues: { ':pk': tableKeys.userPk(userId), ':prefix': 'DEVICE#' },
          ProjectionExpression: 'installId, lastActiveAt, updatedAt, expiresAt',
          ConsistentRead: true,
          ExclusiveStartKey: startKey,
        }),
      )
      for (const i of page.Items ?? []) others.push(i as (typeof others)[number])
      startKey = page.LastEvaluatedKey as Record<string, unknown> | undefined
    } while (startKey)

    return others
      .filter((d) => d.installId !== keep && !isExpired(d, now))
      .sort((a, b) =>
        a.lastActiveAt !== b.lastActiveAt
          ? b.lastActiveAt.localeCompare(a.lastActiveAt)
          : b.updatedAt.localeCompare(a.updatedAt),
      )
      .slice(MAX_DEVICES_PER_USER - 1)
      .map((d) => d.installId)
  }

  private deviceKey(userId: string, installId: string) {
    return { pk: tableKeys.userPk(userId), sk: tableKeys.deviceSk(installId) }
  }

  private ownerKey(installId: string) {
    return { pk: tableKeys.installPk(installId), sk: 'OWNER' }
  }
}

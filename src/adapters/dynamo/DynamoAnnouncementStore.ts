/**
 * DynamoDB adapter for the AnnouncementStore port (docs/push/decisions.md, decision 5). Single table, no index:
 *
 *   pk=ANNOUNCEMENT               sk=<sendAt ISO>#<id>  the announcement and its cursor (afterInstallId);
 *                                                       expiresAt = sendAt + 7 days; deleted once sent
 *   pk=ANNOUNCEMENT_LIMIT         sk=LATEST             when the next one is allowed
 *   pk=ANNOUNCEMENTSENT#<id>      sk=INSTALL#<install>  this install got it; expiresAt = 30 days
 *   pk=AUDIENCE#ANNOUNCEMENTS     sk=<installId>        a device with announcements on, written and removed by
 *                                                       DynamoDeviceRepository; expiresAt = the device's
 *
 * `expiresAt` is the table's TTL attribute (epoch seconds); reads treat an item past it as gone.
 */

import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import type { AnnouncementStore, AudiencePage, StoredAnnouncement } from '../../application/push/Announcements.js'
import type { Clock } from '../../application/ports/Clock.js'
import {
  ANNOUNCEMENT_LIFETIME_MS,
  ANNOUNCEMENT_LIMIT_WINDOW_MS,
  ANNOUNCEMENT_SENT_RETENTION_MS,
  type Announcement,
  type AudienceMember,
} from '../../domain/push/Announcement.js'
import { systemClock } from '../system/systemClock.js'
import { isExpired, type DynamoDb } from './client.js'

export const ANNOUNCEMENT_PK = 'ANNOUNCEMENT'
export const AUDIENCE_PK = 'AUDIENCE#ANNOUNCEMENTS'
const LIMIT_KEY = { pk: 'ANNOUNCEMENT_LIMIT', sk: 'LATEST' }
/** Audience items per read: small, so a tick's pacer is consulted often. */
const AUDIENCE_PAGE = 25

const epochSeconds = (ms: number) => Math.floor(ms / 1000)
const itemKey = (a: Announcement) => ({ pk: ANNOUNCEMENT_PK, sk: `${a.sendAt.toISOString()}#${a.id}` })
const sentKey = (announcementId: string, installId: string) => ({
  pk: `ANNOUNCEMENTSENT#${announcementId}`,
  sk: `INSTALL#${installId}`,
})

const isConditionFailed = (err: unknown) => (err as { name?: string }).name === 'ConditionalCheckFailedException'

type AnnouncementItem = Omit<Announcement, 'sendAt'> & {
  sendAt: string
  afterInstallId?: string
  stuckInstallId?: string
  stuckAttempts?: number
  expiresAt: number
}

export class DynamoAnnouncementStore implements AnnouncementStore {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
    private readonly clock: Clock = systemClock,
  ) {}

  async create(announcement: Announcement, now: Date) {
    const retryAt = new Date(now.getTime() + ANNOUNCEMENT_LIMIT_WINDOW_MS)
    const item: AnnouncementItem = {
      ...announcement,
      sendAt: announcement.sendAt.toISOString(),
      expiresAt: epochSeconds(announcement.sendAt.getTime() + ANNOUNCEMENT_LIFETIME_MS),
    }
    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.tableName,
                Item: {
                  ...LIMIT_KEY,
                  nextAllowedAt: retryAt.toISOString(),
                  expiresAt: epochSeconds(retryAt.getTime()),
                },
                ConditionExpression: 'attribute_not_exists(pk) OR nextAllowedAt <= :now',
                ExpressionAttributeValues: { ':now': now.toISOString() },
              },
            },
            { Put: { TableName: this.tableName, Item: { ...itemKey(announcement), ...item } } },
          ],
        }),
      )
      return { accepted: true as const }
    } catch (err) {
      if ((err as { name?: string }).name !== 'TransactionCanceledException') throw err
      // Cancelled by the limit, or by a throttle or conflict: only the limit item tells them apart.
      const { Item } = await this.db.send(
        new GetCommand({ TableName: this.tableName, Key: LIMIT_KEY, ConsistentRead: true }),
      )
      const next = Item?.nextAllowedAt as string | undefined
      if (next === undefined || next <= now.toISOString()) throw err
      return { accepted: false as const, retryAt: new Date(next) }
    }
  }

  async due(now: Date): Promise<StoredAnnouncement[]> {
    const found: StoredAnnouncement[] = []
    let startKey: Record<string, unknown> | undefined
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk AND sk BETWEEN :from AND :to',
          // Every sk at `now` sorts before `now` + '$' ('#' < '$').
          ExpressionAttributeValues: { ':pk': ANNOUNCEMENT_PK, ':from': '0', ':to': `${now.toISOString()}$` },
          ConsistentRead: true,
          ExclusiveStartKey: startKey,
        }),
      )
      for (const raw of page.Items ?? []) {
        if (isExpired(raw, now)) continue
        const i = raw as AnnouncementItem
        found.push({
          id: i.id,
          title: i.title,
          body: i.body,
          platforms: i.platforms,
          minAppVersion: i.minAppVersion,
          locales: i.locales,
          sendAt: new Date(i.sendAt),
          afterInstallId: i.afterInstallId ?? null,
          stuck: i.stuckInstallId ? { installId: i.stuckInstallId, attempts: i.stuckAttempts ?? 1 } : null,
        })
      }
      startKey = page.LastEvaluatedKey as Record<string, unknown> | undefined
    } while (startKey)
    return found
  }

  async advance(announcement: Announcement, afterInstallId: string): Promise<void> {
    await this.update(announcement, 'SET afterInstallId = :after', { ':after': afterInstallId })
  }

  async markStuck(announcement: Announcement, installId: string, attempts: number): Promise<void> {
    await this.update(announcement, 'SET stuckInstallId = :install, stuckAttempts = :attempts', {
      ':install': installId,
      ':attempts': attempts,
    })
  }

  private async update(announcement: Announcement, expression: string, values: Record<string, unknown>) {
    try {
      await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: itemKey(announcement),
          UpdateExpression: expression,
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: values,
        }),
      )
    } catch (err) {
      if (!isConditionFailed(err)) throw err
    }
  }

  async remove(announcement: Announcement): Promise<void> {
    await this.db.send(new DeleteCommand({ TableName: this.tableName, Key: itemKey(announcement) }))
  }

  async audience(after: string | null): Promise<AudiencePage> {
    const out = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': AUDIENCE_PK },
        ...(after === null ? {} : { ExclusiveStartKey: { pk: AUDIENCE_PK, sk: after } }),
        Limit: AUDIENCE_PAGE,
      }),
    )
    const now = this.clock.now()
    const members = (out.Items ?? [])
      .filter((i) => !isExpired(i, now))
      .map((i) => ({
        installId: i.installId as string,
        userId: i.userId as string,
        platform: i.platform as AudienceMember['platform'],
        appVersion: i.appVersion as string,
        locale: i.locale as string,
      }))
    const last = out.LastEvaluatedKey as { sk: string } | undefined
    return { members, next: last?.sk ?? null }
  }

  async claimSend(announcementId: string, installId: string, now: Date): Promise<boolean> {
    try {
      await this.db.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            ...sentKey(announcementId, installId),
            expiresAt: epochSeconds(now.getTime() + ANNOUNCEMENT_SENT_RETENTION_MS),
          },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      )
      return true
    } catch (err) {
      if (isConditionFailed(err)) return false
      throw err
    }
  }

  async unclaimSend(announcementId: string, installId: string): Promise<void> {
    await this.db.send(new DeleteCommand({ TableName: this.tableName, Key: sentKey(announcementId, installId) }))
  }
}

/** The audience item of a device, for the device repository's transaction. */
export function audienceItem(member: AudienceMember, expiresAt: number) {
  return { pk: AUDIENCE_PK, sk: member.installId, ...member, expiresAt }
}

export const audienceKey = (installId: string) => ({ pk: AUDIENCE_PK, sk: installId })

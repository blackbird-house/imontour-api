/**
 * DynamoDB adapter for UserExportReader.
 * A user's data is one Query on pk = USER#<id>, followed to the last page. The email lookup is a
 * Query on the EMAIL#<normalised email> partition (one lookup item per user), also followed to the
 * last page. No Scan, no index (ADR 0002).
 */

import { QueryCommand } from '@aws-sdk/lib-dynamodb'
import type { UserExportReader, UserExport } from '../../application/admin/UserExportReader.js'
import type { Destination } from '../../domain/trips/Trip.js'
import { tableKeys, type DynamoDb } from './client.js'
import { toDevice } from './DynamoDeviceRepository.js'

type UserItem = {
  pk: string
  sk: string
  userId: string
  displayName: string | null
  email: string | null
  locale: string | null
  createdAt: string
  updatedAt: string
}
type IdentityItem = { pk: string; sk: string; issuer: string; subject: string }
type TripItem = {
  pk: string
  sk: string
  tripId: string
  name: string | null
  schemaVersion: number
  revision: number
  destinations: Destination[]
  createdAt: string
  updatedAt: string
}

export class DynamoUserExportReader implements UserExportReader {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
  ) {}

  async findByEmail(email: string): Promise<UserExport[]> {
    const userIds = await this.findUserIds(email)
    const users = await Promise.all(userIds.map((id) => this.readUserItems(id)))

    const exports = await Promise.all(
      users.map(async (items) => {
        const u = items.find((i) => i.sk === tableKeys.profileSk()) as UserItem | undefined
        if (!u) return null // a lookup item whose profile is gone: nothing to export
        const identities = items
          .filter((i) => (i as { sk: string }).sk.startsWith('IDENTITY#'))
          .map((i) => {
            const item = i as IdentityItem
            return { issuer: item.issuer, subject: item.subject }
          })
        const trips = items
          .filter((i) => (i as { sk: string }).sk.startsWith('TRIP#'))
          .map((i) => {
            const item = i as TripItem
            return {
              id: item.tripId,
              name: item.name,
              schemaVersion: item.schemaVersion,
              revision: item.revision,
              destinations: item.destinations,
              createdAt: item.createdAt,
              updatedAt: item.updatedAt,
            }
          })
        const devices = items
          .filter((i) => (i as { sk: string }).sk.startsWith('DEVICE#'))
          .map((i) => {
            const item = i as unknown as Parameters<typeof toDevice>[0]
            return { installId: item.installId, ...toDevice(item) }
          })
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.installId.localeCompare(b.installId))
        return {
          user: {
            id: u.userId,
            displayName: u.displayName,
            email: u.email,
            locale: u.locale,
            createdAt: u.createdAt,
            updatedAt: u.updatedAt,
          },
          identities,
          trips,
          devices,
        }
      }),
    )
    return exports.filter((e): e is UserExport => e !== null)
  }

  /** The ids of the users whose lookup item sits in the EMAIL# partition, across all pages. */
  private async findUserIds(email: string): Promise<string[]> {
    const userIds: string[] = []
    let startKey: Record<string, unknown> | undefined
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': tableKeys.emailPk(email) },
          ExclusiveStartKey: startKey,
        }),
      )
      for (const item of page.Items ?? []) userIds.push((item as { userId: string }).userId)
      startKey = page.LastEvaluatedKey
    } while (startKey)
    return userIds
  }

  /** Every item under pk = USER#<id>, across all pages. */
  private async readUserItems(userId: string): Promise<Array<UserItem | IdentityItem | TripItem>> {
    const items: Array<UserItem | IdentityItem | TripItem> = []
    let startKey: Record<string, unknown> | undefined
    do {
      const page = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': tableKeys.userPk(userId) },
          ExclusiveStartKey: startKey,
        }),
      )
      items.push(...((page.Items ?? []) as Array<UserItem | IdentityItem | TripItem>))
      startKey = page.LastEvaluatedKey
    } while (startKey)
    return items
  }
}

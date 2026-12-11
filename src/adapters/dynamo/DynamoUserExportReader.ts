/**
 * DynamoDB adapter for UserExportReader.
 * A user's data is one Query on pk = USER#<id>, followed to the last page. The email lookup is a
 * Scan filtered on email (admin use, low frequency), also followed to the last page.
 */

import { QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb'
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
    // A Scan reads at most 1 MB per call and applies the filter afterwards, so a page can be empty
    // while later pages hold matches: follow LastEvaluatedKey to the end.
    // TODO(owner): a GSI on the normalized email of PROFILE items would replace this table scan,
    // but it is a template.yaml and provisioned-capacity change, so the owner decides.
    const userItems: UserItem[] = []
    let startKey: Record<string, unknown> | undefined
    do {
      const page = await this.db.send(
        new ScanCommand({
          TableName: this.tableName,
          FilterExpression: 'sk = :sk AND email = :email',
          ExpressionAttributeValues: { ':sk': tableKeys.profileSk(), ':email': email.toLowerCase() },
          ExclusiveStartKey: startKey,
        }),
      )
      userItems.push(...((page.Items ?? []) as UserItem[]))
      startKey = page.LastEvaluatedKey
    } while (startKey)

    return Promise.all(
      userItems.map(async (u) => {
        const userId = u.userId
        const items = await this.readUserItems(userId)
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

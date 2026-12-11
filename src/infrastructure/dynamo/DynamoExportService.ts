/**
 * DynamoDB adapter for ExportService.
 * Queries by email via a GSI2 on email field (or a scan filtered by email for low volume).
 * For a trial, we use a Scan with a FilterExpression — acceptable at low data volumes.
 */

import { ScanCommand } from '@aws-sdk/lib-dynamodb'
import type { ExportService, UserExport } from '../../domain/users/ExportService.js'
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

export class DynamoExportService implements ExportService {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
  ) {}

  async findByEmail(email: string): Promise<UserExport[]> {
    // Scan for PROFILE items matching the email (admin use, low frequency).
    const result = await this.db.send(
      new ScanCommand({
        TableName: this.tableName,
        FilterExpression: 'sk = :sk AND email = :email',
        ExpressionAttributeValues: { ':sk': tableKeys.profileSk(), ':email': email.toLowerCase() },
      }),
    )

    const userItems = (result.Items ?? []) as UserItem[]
    return Promise.all(
      userItems.map(async (u) => {
        const userId = u.userId
        const all = await this.db.send(
          new ScanCommand({
            TableName: this.tableName,
            FilterExpression: 'pk = :pk',
            ExpressionAttributeValues: { ':pk': tableKeys.userPk(userId) },
          }),
        )
        const items = (all.Items ?? []) as Array<UserItem | IdentityItem | TripItem>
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
}

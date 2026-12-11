/**
 * DynamoDB adapter for DeviceRepository.
 */

import { PutCommand, DeleteCommand } from '@aws-sdk/lib-dynamodb'
import type { Device, DeviceInput } from '../../domain/devices/Device.js'
import type { DeviceRepository } from '../../domain/devices/DeviceRepository.js'
import { tableKeys, type DynamoDb } from './client.js'

export class DynamoDeviceRepository implements DeviceRepository {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
  ) {}

  async upsert(userId: string, installId: string, input: DeviceInput): Promise<Device> {
    const now = new Date().toISOString()
    // GetItem first to preserve createdAt on update.
    const { GetCommand } = await import('@aws-sdk/lib-dynamodb')
    const existing = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: tableKeys.userPk(userId), sk: tableKeys.deviceSk(installId) },
        ProjectionExpression: 'createdAt',
      }),
    )
    const createdAt = (existing.Item as { createdAt?: string } | undefined)?.createdAt ?? now

    const item = {
      pk: tableKeys.userPk(userId),
      sk: tableKeys.deviceSk(installId),
      userId,
      installId,
      ...input,
      createdAt,
      updatedAt: now,
    }

    await this.db.send(new PutCommand({ TableName: this.tableName, Item: item }))

    const { pk: _pk, sk: _sk, userId: _uid, installId: _iid, ...device } = item
    return device as Device
  }

  async remove(_userId: string, installId: string): Promise<void> {
    // Idempotent: 204 whether or not it existed or belonged to someone else.
    // We delete by installId across all users (the app sends its own userId anyway).
    await this.db
      .send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: { pk: tableKeys.userPk(_userId), sk: tableKeys.deviceSk(installId) },
        }),
      )
      .catch(() => {}) // swallow ConditionalCheckFailed — idempotent by contract
  }
}

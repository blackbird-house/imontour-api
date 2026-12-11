/**
 * DynamoDB adapter for HealthPort.
 * A DescribeTable call is cheap (~0 RCUs) and confirms connectivity.
 */

import { DescribeTableCommand } from '@aws-sdk/client-dynamodb'
import type { HealthPort } from '../../application/ports/HealthCheck.js'
import type { DynamoDb } from './client.js'

export class DynamoHealthAdapter implements HealthPort {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
  ) {}

  async ping(): Promise<void> {
    await this.db.send(new DescribeTableCommand({ TableName: this.tableName }))
  }
}

/**
 * DynamoDB adapter for HealthCheck.
 * A DescribeTable call is cheap (~0 RCUs) and confirms connectivity.
 */

import { DescribeTableCommand } from '@aws-sdk/client-dynamodb'
import type { HealthCheck } from '../../application/ports/HealthCheck.js'
import type { DynamoDb } from './client.js'

export class DynamoHealthCheck implements HealthCheck {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
  ) {}

  async ping(): Promise<void> {
    await this.db.send(new DescribeTableCommand({ TableName: this.tableName }))
  }
}

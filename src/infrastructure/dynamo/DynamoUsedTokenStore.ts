/** DynamoDB adapter for UsedTokenStore: one conditional put per sign-in, cleaned up by TTL. */

import { createHash } from 'node:crypto'
import { PutCommand } from '@aws-sdk/lib-dynamodb'
import type { UsedTokenStore } from '../../auth/UsedTokenStore.js'
import { tableKeys, type DynamoDb } from './client.js'

/** Longer than any token is accepted (10 minutes from `iat` plus 60 s clock tolerance). */
const KEEP_SECONDS = 15 * 60

export class DynamoUsedTokenStore implements UsedTokenStore {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
    private readonly now: () => number = Date.now,
  ) {}

  async claim(token: string): Promise<boolean> {
    // Only the hash is stored: the token itself never lands in the table.
    const hash = createHash('sha256').update(token).digest('hex')
    try {
      await this.db.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            pk: tableKeys.usedTokenPk(hash),
            sk: tableKeys.usedTokenSk(),
            expiresAt: Math.floor(this.now() / 1000) + KEEP_SECONDS,
          },
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      )
      return true
    } catch (err) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return false
      throw err
    }
  }
}

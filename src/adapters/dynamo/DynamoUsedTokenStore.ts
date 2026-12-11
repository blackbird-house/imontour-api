/** DynamoDB adapter for UsedTokenStore: one conditional put per sign-in, cleaned up by TTL. */

import { createHash } from 'node:crypto'
import { PutCommand } from '@aws-sdk/lib-dynamodb'
import type { UsedTokenStore } from '../../application/ports/UsedTokenStore.js'
import { tableKeys, type DynamoDb } from './client.js'

/** Longer than any token is accepted (10 minutes from `iat` plus 60 s clock tolerance). */
const KEEP_SECONDS = 15 * 60

/**
 * SHA-256 of the token's decoded signature bytes. Not of the token text: base64url decoders
 * (jose included) accept several spellings of the same signature (unused trailing bits, `=`
 * padding), and each spelling would otherwise get its own record and replay once more. The
 * signature covers the exact header and payload text, so equal signature bytes mean the same
 * token. Only this hash is stored; the token never lands in the table.
 */
export function signatureFingerprint(token: string): string {
  const parts = token.split('.')
  if (parts.length !== 3 || parts[2] === '') throw new Error('not a JWS')
  return createHash('sha256').update(Buffer.from(parts[2]!, 'base64url')).digest('hex')
}

export class DynamoUsedTokenStore implements UsedTokenStore {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
    private readonly now: () => number = Date.now,
  ) {}

  async claim(token: string): Promise<boolean> {
    const hash = signatureFingerprint(token)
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

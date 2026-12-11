/**
 * DynamoDB adapter for IdentityRepository.
 * Implements find-or-create with a DynamoDB transaction for race safety.
 */

import { randomUUID } from 'node:crypto'
import { TransactWriteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import type { Identity } from '../../domain/users/User.js'
import type { IdentityRepository } from '../../domain/users/IdentityRepository.js'
import { tableKeys, type DynamoDb } from './client.js'

type IdentityItem = {
  pk: string
  sk: string
  gsi1pk: string
  gsi1sk: string
  userId: string
  issuer: string
  subject: string
}

type UserProfileItem = {
  pk: string
  sk: string
  userId: string
  displayName: null
  email: string | null
  locale: null
  createdAt: string
  updatedAt: string
}

export class DynamoIdentityRepository implements IdentityRepository {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
  ) {}

  async resolveUserId(identity: Identity): Promise<string> {
    const { issuer, subject } = identity

    // Fast path: identity already exists.
    const found = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: 'GSI1',
        KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk = :sk',
        ExpressionAttributeValues: { ':pk': tableKeys.gsi1pk(issuer), ':sk': tableKeys.gsi1sk(subject) },
        ProjectionExpression: 'userId',
        Limit: 1,
      }),
    )

    const existing = found.Items?.[0] as { userId: string } | undefined
    if (existing) return existing.userId

    // Slow path: first login — create user + identity in a transaction.
    const userId = randomUUID()
    const now = new Date().toISOString()

    const userItem: UserProfileItem = {
      pk: tableKeys.userPk(userId),
      sk: tableKeys.profileSk(),
      userId,
      displayName: null,
      email: identity.email ?? null,
      locale: null,
      createdAt: now,
      updatedAt: now,
    }

    const identityItem: IdentityItem = {
      pk: tableKeys.userPk(userId),
      sk: tableKeys.identitySk(issuer, subject),
      gsi1pk: tableKeys.gsi1pk(issuer),
      gsi1sk: tableKeys.gsi1sk(subject),
      userId,
      issuer,
      subject,
    }

    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: { TableName: this.tableName, Item: userItem } },
            { Put: { TableName: this.tableName, Item: identityItem } },
          ],
        }),
      )
      return userId
    } catch (err) {
      if ((err as { name?: string }).name === 'TransactionCanceledException') {
        // Another concurrent first-login won the race; re-read.
        const retry = await this.db.send(
          new QueryCommand({
            TableName: this.tableName,
            IndexName: 'GSI1',
            KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk = :sk',
            ExpressionAttributeValues: { ':pk': tableKeys.gsi1pk(issuer), ':sk': tableKeys.gsi1sk(subject) },
            ProjectionExpression: 'userId',
            Limit: 1,
          }),
        )
        const winner = retry.Items?.[0] as { userId: string } | undefined
        if (winner) return winner.userId
      }
      throw err
    }
  }
}

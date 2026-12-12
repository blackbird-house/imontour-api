/**
 * DynamoDB adapter for IdentityRepository.
 *
 * Each identity has an owner item, pk=IDENTITY#<issuer>#<subject> sk=OWNER, naming its userId.
 * The first sign-in writes it in one transaction with the user's profile and identity items, on
 * the condition that it does not exist yet. Of two concurrent first sign-ins only one transaction
 * succeeds; the other is cancelled as a whole (so its profile is never written) and reads the
 * winner's userId. A user with an email also gets its EMAIL# lookup item in that transaction. Lookups are a strongly consistent GetItem on that key: one read, never stale.
 */

import { GetCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import type { Identity } from '../../domain/users/User.js'
import type { IdentityRepository } from '../../application/users/IdentityRepository.js'
import type { Clock } from '../../application/ports/Clock.js'
import type { IdGenerator } from '../../application/ports/IdGenerator.js'
import { randomIds } from '../system/randomIds.js'
import { systemClock } from '../system/systemClock.js'
import { tableKeys, type DynamoDb } from './client.js'

type IdentityItem = {
  pk: string
  sk: string
  userId: string
  issuer: string
  subject: string
}

type IdentityOwnerItem = {
  pk: string
  sk: string
  userId: string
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
  private readonly clock: Clock
  private readonly ids: IdGenerator

  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
    /** The new user's id and creation time; the system's by default. */
    options: { clock?: Clock; ids?: IdGenerator } = {},
  ) {
    this.clock = options.clock ?? systemClock
    this.ids = options.ids ?? randomIds
  }

  async resolveUserId(identity: Identity): Promise<string> {
    const { issuer, subject } = identity

    // Fast path: the identity already has an owner.
    const existing = await this.findOwner(issuer, subject)
    if (existing) return existing

    // First sign-in: create the user, its identity and the owner item, all or nothing.
    const userId = this.ids.newId()
    const now = this.clock.now().toISOString()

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
      userId,
      issuer,
      subject,
    }

    // The email lookup item goes in the same transaction, so it exists exactly when the profile does.
    const lookupKey = tableKeys.emailLookupKey(userItem.email, userId)

    const ownerItem: IdentityOwnerItem = { ...this.ownerKey(issuer, subject), userId }

    try {
      await this.db.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: { TableName: this.tableName, Item: ownerItem, ConditionExpression: 'attribute_not_exists(pk)' } },
            { Put: { TableName: this.tableName, Item: userItem } },
            { Put: { TableName: this.tableName, Item: identityItem } },
            ...(lookupKey ? [{ Put: { TableName: this.tableName, Item: { ...lookupKey, userId } } }] : []),
          ],
        }),
      )
      return userId
    } catch (err) {
      if ((err as { name?: string }).name === 'TransactionCanceledException') {
        // Another first sign-in won (its owner item exists now), or a concurrent write conflicted.
        // Nothing of ours was written. Return the winner, if there is one.
        const winner = await this.findOwner(issuer, subject)
        if (winner) return winner
      }
      throw err
    }
  }

  private async findOwner(issuer: string, subject: string): Promise<string | undefined> {
    const { Item } = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: this.ownerKey(issuer, subject),
        ProjectionExpression: 'userId',
        ConsistentRead: true,
      }),
    )
    return (Item as Pick<IdentityOwnerItem, 'userId'> | undefined)?.userId
  }

  private ownerKey(issuer: string, subject: string) {
    return { pk: tableKeys.identityOwnerPk(issuer, subject), sk: tableKeys.ownerSk() }
  }
}

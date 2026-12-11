/**
 * DynamoDB adapter for UserRepository.
 */

import { BatchWriteItemCommand } from '@aws-sdk/client-dynamodb'
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { marshall } from '@aws-sdk/util-dynamodb'
import type { Identity, UpdateUserInput, User } from '../../domain/users/User.js'
import type { UserRepository } from '../../domain/users/UserRepository.js'
import { tableKeys, type DynamoDb } from './client.js'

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

function itemToUser(item: UserItem): User {
  return {
    id: item.userId,
    displayName: item.displayName,
    email: item.email,
    locale: item.locale,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  }
}

export class DynamoUserRepository implements UserRepository {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
  ) {}

  async get(userId: string): Promise<User | null> {
    const result = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: tableKeys.userPk(userId), sk: tableKeys.profileSk() },
      }),
    )
    return result.Item ? itemToUser(result.Item as UserItem) : null
  }

  async update(userId: string, patch: UpdateUserInput): Promise<User | null> {
    const setParts: string[] = ['updatedAt = :now']
    const values: Record<string, unknown> = { ':now': new Date().toISOString() }

    if (patch.displayName !== undefined) {
      setParts.push('displayName = :dn')
      values[':dn'] = patch.displayName
    }
    if (patch.locale !== undefined) {
      setParts.push('locale = :locale')
      values[':locale'] = patch.locale
    }

    if (setParts.length === 1) return this.get(userId)

    try {
      const result = await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { pk: tableKeys.userPk(userId), sk: tableKeys.profileSk() },
          UpdateExpression: `SET ${setParts.join(', ')}`,
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        }),
      )
      return itemToUser(result.Attributes as UserItem)
    } catch (err) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return null
      throw err
    }
  }

  async remove(userId: string): Promise<Identity[] | null> {
    // 1. Query all items for this user.
    const allItems: { pk: string; sk: string }[] = []
    let lastKey: Record<string, unknown> | undefined
    do {
      const result = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': tableKeys.userPk(userId) },
          ProjectionExpression: 'pk, sk',
          ExclusiveStartKey: lastKey,
        }),
      )
      for (const item of result.Items ?? []) allItems.push(item as { pk: string; sk: string })
      lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined
    } while (lastKey)

    if (allItems.length === 0) return null

    // Collect identities before deleting.
    const identities: Identity[] = allItems
      .filter((i) => i.sk.startsWith('IDENTITY#'))
      .map((i) => {
        const withoutPrefix = i.sk.slice('IDENTITY#'.length)
        const idx = withoutPrefix.indexOf('#')
        return {
          issuer: idx >= 0 ? withoutPrefix.slice(0, idx) : withoutPrefix,
          subject: idx >= 0 ? withoutPrefix.slice(idx + 1) : '',
        }
      })

    // The install → owner items of this user's devices live outside the user partition.
    for (const item of allItems.filter((i) => i.sk.startsWith('DEVICE#'))) {
      allItems.push({ pk: tableKeys.installPk(item.sk.slice('DEVICE#'.length)), sk: 'OWNER' })
    }

    // 2. Batch-delete 25 at a time.
    for (let i = 0; i < allItems.length; i += 25) {
      await this.db.send(
        new BatchWriteItemCommand({
          RequestItems: {
            [this.tableName]: allItems.slice(i, i + 25).map((item) => ({
              DeleteRequest: { Key: marshall({ pk: item.pk, sk: item.sk }) },
            })),
          },
        }),
      )
    }

    return identities
  }
}

/**
 * DynamoDB adapter for the UserRepository port.
 */

import { BatchWriteItemCommand, type WriteRequest } from '@aws-sdk/client-dynamodb'
import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { marshall } from '@aws-sdk/util-dynamodb'
import type { Identity, UpdateUserInput, User } from '../../domain/users/User.js'
import type { UserRepository } from '../../application/users/UserRepository.js'
import { isExpired, tableKeys, type DynamoDb } from './client.js'
import { audienceKey } from './DynamoAnnouncementStore.js'
import { RESCHEDULE_PK } from './DynamoReminderLedger.js'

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

/** Retries of `UnprocessedItems` after the first attempt, and the backoff's base delay. */
const MAX_BATCH_RETRIES = 5
const BASE_DELAY_MS = 50
/** Overall budget for one `remove`, well under the Lambda timeout (10 s in template.yaml). */
const REMOVE_DEADLINE_MS = 6000

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export class DynamoUserRepository implements UserRepository {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
    /** Injectable so tests do not wait for the backoff. */
    private readonly sleep: (ms: number) => Promise<void> = sleepFor,
    /** Injectable clock for the overall deadline. */
    private readonly now: () => number = Date.now,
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

  async update(userId: string, patch: UpdateUserInput, updatedAt: Date): Promise<User | null> {
    const setParts: string[] = ['updatedAt = :now']
    const values: Record<string, unknown> = { ':now': updatedAt.toISOString() }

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
    const allItems: {
      pk: string
      sk: string
      issuer?: string
      subject?: string
      email?: string | null
      expiresAt?: number
      preferences?: { announcements?: unknown }
    }[] = []
    let lastKey: Record<string, unknown> | undefined
    do {
      const result = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': tableKeys.userPk(userId) },
          ProjectionExpression: 'pk, sk, issuer, subject, email, expiresAt, preferences',
          ExclusiveStartKey: lastKey,
        }),
      )
      for (const item of result.Items ?? []) allItems.push(item as (typeof allItems)[number])
      lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined
    } while (lastKey)

    if (allItems.length === 0) return null

    // Collect identities before deleting (from the item's attributes: an issuer may contain '#').
    const identities: Identity[] = allItems
      .filter((i) => i.sk.startsWith('IDENTITY#'))
      .map((i) => ({ issuer: i.issuer ?? '', subject: i.subject ?? '' }))

    // Owner items live outside the user partition. The install → user items go with the devices.
    // The identity → user items must outlive everything else: while one exists, the next sign-in
    // resolves to this user; if it were deleted first and the deletion then failed, that sign-in
    // would create a NEW user and this user's data would be orphaned for good.
    // An expired device's owner item is skipped: TTL may already have deleted it and another account
    // registered the install since, so the item may name someone else now. If it is still ours, it has
    // expired too, and TTL removes it.
    const devices = allItems.filter((i) => i.sk.startsWith('DEVICE#') && !isExpired(i, new Date(this.now())))
    const installId = (i: { sk: string }) => i.sk.slice('DEVICE#'.length)
    const installOwners = devices.map((i) => ({ pk: tableKeys.installPk(installId(i)), sk: tableKeys.ownerSk() }))
    // Their announcement audience items too, so a locale or app version never outlives the account.
    const audience = devices.filter((i) => i.preferences?.announcements === true).map((i) => audienceKey(installId(i)))
    const identityOwners = identities.map(({ issuer, subject }) => ({
      pk: tableKeys.identityOwnerPk(issuer, subject),
      sk: tableKeys.ownerSk(),
    }))

    // 2. Delete in an order where a partial failure always leaves what a retry needs:
    //   a. everything except identity items, identity owners and the profile (install owners and audience
    //      items first, in their own batches; then devices, trips, ...), in batches with backoff;
    //   b. the identity items, the identity owners and the profile together in ONE transaction,
    //      as the very last step: all or nothing. Until it commits, the identity still resolves to
    //      this user and a retry still finds the identities, so a retry finishes the job.
    const isLast = (i: { sk: string }) => i.sk === tableKeys.profileSk() || i.sk.startsWith('IDENTITY#')
    const others = allItems.filter((i) => !isLast(i))
    // The EMAIL# lookup item goes with the profile, so it never outlives it (a retry reads the email
    // from the profile, which is still there until this transaction commits). The push tick's
    // reschedule mark for this user goes too (it lives outside the partition).
    const profile = allItems.find((i) => i.sk === tableKeys.profileSk())
    const emailLookup = tableKeys.emailLookupKey(profile?.email, userId)
    const last = [
      ...allItems.filter(isLast),
      ...identityOwners,
      ...(emailLookup ? [emailLookup] : []),
      { pk: RESCHEDULE_PK, sk: tableKeys.userPk(userId) },
    ]

    // Install owners and audience items get their own batches, finished before any device is touched: a retry
    // derives them from the DEVICE# items, so a device must not go while those are still there.
    const deadline = this.now() + REMOVE_DEADLINE_MS
    for (const group of [[...installOwners, ...audience], others]) {
      for (let i = 0; i < group.length; i += 25) {
        await this.batchDelete(
          group.slice(i, i + 25).map((item) => ({
            DeleteRequest: { Key: marshall({ pk: item.pk, sk: item.sk }) },
          })),
          deadline,
        )
      }
    }
    await this.transactDelete(last, deadline)

    // 3. Sweep: the push tick may have added a reminder row after step 1 read the partition. It can't
    //    add one now that the profile is gone (DynamoReminderLedger.add checks it), so whatever is
    //    left was written before, and this removes it. If this fails, those rows still expire by TTL.
    // A device registered in that window also has its owner and audience items outside the partition.
    const left = await this.partitionKeys(userId)
    const lateInstalls = left.filter((i) => i.sk.startsWith('DEVICE#')).map((i) => i.sk.slice('DEVICE#'.length))
    const leftovers = [
      ...lateInstalls.flatMap((id) => [{ pk: tableKeys.installPk(id), sk: tableKeys.ownerSk() }, audienceKey(id)]),
      ...left,
    ]
    for (let i = 0; i < leftovers.length; i += 25) {
      await this.batchDelete(
        leftovers.slice(i, i + 25).map((item) => ({ DeleteRequest: { Key: marshall(item) } })),
        deadline,
      )
    }

    return identities
  }

  /** The keys of every item left in the user's partition. */
  private async partitionKeys(userId: string): Promise<{ pk: string; sk: string }[]> {
    const keys: { pk: string; sk: string }[] = []
    let lastKey: Record<string, unknown> | undefined
    do {
      const result = await this.db.send(
        new QueryCommand({
          TableName: this.tableName,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': tableKeys.userPk(userId) },
          ProjectionExpression: 'pk, sk',
          ConsistentRead: true,
          ExclusiveStartKey: lastKey,
        }),
      )
      for (const item of result.Items ?? []) keys.push({ pk: item.pk as string, sk: item.sk as string })
      lastKey = result.LastEvaluatedKey as Record<string, unknown> | undefined
    } while (lastKey)
    return keys
  }

  /**
   * Send one BatchWriteItem and retry what DynamoDB returns as `UnprocessedItems` (it does that
   * under throttling, with no error) with exponential backoff and full jitter. If items are still
   * left after the retries, or the next wait would pass `deadline`, throw: the request fails (500)
   * and the app retries. That is safe because `remove` deletes in an order that keeps the profile
   * and identity items until everything else is gone, so the next call still finds the user,
   * returns its identities and deletes what is left. Never report success with data left behind.
   */
  private async batchDelete(requests: WriteRequest[], deadline: number): Promise<void> {
    let pending = requests
    for (let attempt = 0; ; attempt++) {
      const result = await this.db.send(new BatchWriteItemCommand({ RequestItems: { [this.tableName]: pending } }))
      pending = result.UnprocessedItems?.[this.tableName] ?? []
      if (pending.length === 0) return
      const delay = Math.random() * BASE_DELAY_MS * 2 ** attempt
      if (attempt >= MAX_BATCH_RETRIES || this.now() + delay > deadline) {
        throw new Error(`Account deletion incomplete: ${pending.length} unprocessed items after ${attempt} retries`)
      }
      await this.sleep(delay)
    }
  }

  /**
   * Delete the given items in one TransactWriteItems (limit 100; a user has one profile and a few
   * identities). A cancelled transaction (throttling or a conflict) deletes nothing, so it is
   * retried whole with the same backoff and deadline as `batchDelete`; other errors propagate.
   */
  private async transactDelete(items: { pk: string; sk: string }[], deadline: number): Promise<void> {
    if (items.length === 0) return
    if (items.length > 100) throw new Error(`Account deletion incomplete: ${items.length} items exceed one transaction`)
    for (let attempt = 0; ; attempt++) {
      try {
        await this.db.send(
          new TransactWriteCommand({
            TransactItems: items.map((item) => ({
              Delete: { TableName: this.tableName, Key: { pk: item.pk, sk: item.sk } },
            })),
          }),
        )
        return
      } catch (err) {
        if ((err as { name?: string }).name !== 'TransactionCanceledException') throw err
        const delay = Math.random() * BASE_DELAY_MS * 2 ** attempt
        if (attempt >= MAX_BATCH_RETRIES || this.now() + delay > deadline) {
          throw new Error(`Account deletion incomplete: transaction cancelled after ${attempt} retries`, { cause: err })
        }
        await this.sleep(delay)
      }
    }
  }
}

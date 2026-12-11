import { BatchWriteItemCommand } from '@aws-sdk/client-dynamodb'
import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoIdentityRepository } from '../../src/infrastructure/dynamo/DynamoIdentityRepository.js'
import { DynamoUserRepository } from '../../src/infrastructure/dynamo/DynamoUserRepository.js'
import { tableKeys } from '../../src/infrastructure/dynamo/client.js'
import { FakeDynamo } from '../helpers/fakeDynamo.js'

const TABLE = 'imontour-test'
const ISSUER = 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_test'

type BatchInput = { RequestItems: Record<string, unknown[]> }

/**
 * A FakeDynamo that throttles `BatchWriteItem` the way DynamoDB does: it applies only the first
 * `applyPerCall` requests of a call and returns the rest as `UnprocessedItems`. `Infinity`
 * applies everything (no throttling); `0` never applies anything.
 */
class ThrottledDynamo extends FakeDynamo {
  applyPerCall = Infinity
  /** Size of every BatchWriteItem call as the repository sent it. */
  readonly batchSizes: number[] = []

  override async send(command: { input: unknown }): Promise<unknown> {
    if (!(command instanceof BatchWriteItemCommand)) return super.send(command)

    const input = command.input as unknown as BatchInput
    const [table, requests] = Object.entries(input.RequestItems)[0]!
    this.batchSizes.push(requests.length)
    if (this.applyPerCall === Infinity) return super.send(command)

    const applied = requests.slice(0, this.applyPerCall)
    const left = requests.slice(this.applyPerCall)
    if (applied.length > 0) {
      await super.send(new BatchWriteItemCommand({ RequestItems: { [table]: applied } } as never))
    }
    return { UnprocessedItems: left.length > 0 ? { [table]: left } : {} }
  }
}

let db: ThrottledDynamo
let identities: DynamoIdentityRepository
let users: DynamoUserRepository
let sleeps: number[]

beforeEach(() => {
  db = new ThrottledDynamo()
  sleeps = []
  identities = new DynamoIdentityRepository(db.client, TABLE)
  users = new DynamoUserRepository(db.client, TABLE, async (ms) => {
    sleeps.push(ms)
  })
})

const batches = () => db.batchSizes

describe('DynamoUserRepository.remove', () => {
  it('deletes the user partition and owner items in one batch and does not sleep', async () => {
    const userId = await identities.resolveUserId({ issuer: ISSUER, subject: 'sub-1', email: 'a@example.com' })

    const removed = await users.remove(userId)

    expect(removed).toEqual([{ issuer: ISSUER, subject: 'sub-1' }])
    expect(db.all()).toEqual([])
    expect(batches()).toHaveLength(1)
    expect(sleeps).toEqual([])
  })

  it('returns null for an unknown user', async () => {
    expect(await users.remove('nobody')).toBeNull()
  })

  it('retries unprocessed items with backoff until everything is deleted', async () => {
    const userId = await identities.resolveUserId({ issuer: ISSUER, subject: 'sub-2', email: 'b@example.com' })
    // Throttled: one request per call, so the remaining ones come back as UnprocessedItems.
    db.applyPerCall = 1

    await users.remove(userId)

    expect(db.all()).toEqual([])
    expect(batches().length).toBeGreaterThan(1)
    expect(sleeps.length).toBe(batches().length - 1)
    // Exponential: each wait's ceiling doubles, and jitter keeps it within [0, ceiling].
    sleeps.forEach((ms, i) => {
      expect(ms).toBeGreaterThanOrEqual(0)
      expect(ms).toBeLessThanOrEqual(50 * 2 ** i)
    })
  })

  it('retries only the items that were left, not the whole batch', async () => {
    const userId = await identities.resolveUserId({ issuer: ISSUER, subject: 'sub-3', email: 'c@example.com' })
    db.applyPerCall = 1

    await users.remove(userId)

    // 3 items, one applied per call: 3, then 2, then 1.
    expect(batches()).toEqual([3, 2, 1])
  })

  it('throws instead of returning when items are still unprocessed after the retries', async () => {
    const userId = await identities.resolveUserId({ issuer: ISSUER, subject: 'sub-4', email: 'd@example.com' })
    db.applyPerCall = 0

    await expect(users.remove(userId)).rejects.toThrow(/unprocessed/i)

    // 1 first attempt + 5 retries, and the data is still there for the app's retry to finish.
    expect(batches()).toHaveLength(6)
    expect(sleeps).toHaveLength(5)
    expect(db.get({ pk: tableKeys.userPk(userId), sk: tableKeys.profileSk() })).toBeDefined()
  })

  it('can be called again after a failed deletion and finishes the job', async () => {
    const userId = await identities.resolveUserId({ issuer: ISSUER, subject: 'sub-5', email: 'e@example.com' })
    db.applyPerCall = 0
    await expect(users.remove(userId)).rejects.toThrow()

    db.applyPerCall = Infinity
    const removed = await users.remove(userId)

    expect(removed).toEqual([{ issuer: ISSUER, subject: 'sub-5' }])
    expect(db.all()).toEqual([])
  })
})

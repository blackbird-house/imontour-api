import { BatchWriteItemCommand } from '@aws-sdk/client-dynamodb'
import { PutCommand } from '@aws-sdk/lib-dynamodb'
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
  /** When set, decides per call (1-based) how many requests to apply; overrides `applyPerCall`. */
  applyForCall?: (call: number) => number

  override async send(command: { input: unknown }): Promise<unknown> {
    if (!(command instanceof BatchWriteItemCommand)) return super.send(command)

    const input = command.input as unknown as BatchInput
    const [table, requests] = Object.entries(input.RequestItems)[0]!
    this.batchSizes.push(requests.length)
    const limit = this.applyForCall ? this.applyForCall(this.batchSizes.length) : this.applyPerCall
    if (limit === Infinity) return super.send(command)

    const applied = requests.slice(0, limit)
    const left = requests.slice(limit)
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
let clock: number

beforeEach(() => {
  db = new ThrottledDynamo()
  sleeps = []
  clock = 0
  identities = new DynamoIdentityRepository(db.client, TABLE)
  users = new DynamoUserRepository(
    db.client,
    TABLE,
    async (ms) => {
      sleeps.push(ms)
      clock += ms
    },
    () => clock,
  )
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
  describe('partial failure across several batches', () => {
    const DEVICES = 30 // 1 profile + 1 identity + 30 devices + 1 identity owner + 30 install owners = 63 items

    async function seedUser(subject: string) {
      const userId = await identities.resolveUserId({ issuer: ISSUER, subject, email: `${subject}@example.com` })
      for (let n = 0; n < DEVICES; n++) {
        const installId = `install-${n}`
        const items = [
          { pk: tableKeys.userPk(userId), sk: tableKeys.deviceSk(installId), userId, installId },
          { pk: tableKeys.installPk(installId), sk: tableKeys.ownerSk(), userId },
        ]
        for (const Item of items) await db.client.send(new PutCommand({ TableName: TABLE, Item }))
      }
      return userId
    }

    const identityKey = (userId: string, subject: string) => ({
      pk: tableKeys.userPk(userId),
      sk: tableKeys.identitySk(ISSUER, subject),
    })

    it('uses several batches for a big account', async () => {
      const userId = await seedUser('big-0')
      await users.remove(userId)
      expect(batches()).toEqual([25, 25, 13])
      expect(db.all()).toEqual([])
    })

    it('after the first batch succeeds and a later one fails, remove throws and a retry finishes everything', async () => {
      const userId = await seedUser('big-1')
      db.applyForCall = (call) => (call === 1 ? Infinity : 0)

      await expect(users.remove(userId)).rejects.toThrow(/unprocessed/i)

      // The identity and the profile are still readable, so a retry can still find the identities.
      expect(db.get(identityKey(userId, 'big-1'))).toBeDefined()
      expect(db.get({ pk: tableKeys.userPk(userId), sk: tableKeys.profileSk() })).toBeDefined()

      db.applyForCall = undefined
      const removed = await users.remove(userId)

      expect(removed).toEqual([{ issuer: ISSUER, subject: 'big-1' }])
      // Including the owner items, which live outside the user's partition.
      expect(db.all()).toEqual([])
    })

    it('keeps the profile and identities when only the last batch fails, and a retry returns them', async () => {
      const userId = await seedUser('big-2')
      // Batches 1 and 2 pass; the final batch (profile + identity) is never applied.
      db.applyForCall = (call) => (call <= 2 ? Infinity : 0)

      await expect(users.remove(userId)).rejects.toThrow(/unprocessed/i)

      // The owner items are already gone; the identity and profile are still there.
      expect(db.all().filter((i) => i.sk === tableKeys.ownerSk())).toEqual([])
      expect(db.get(identityKey(userId, 'big-2'))).toBeDefined()
      expect(db.get({ pk: tableKeys.userPk(userId), sk: tableKeys.profileSk() })).toBeDefined()

      db.applyForCall = undefined
      expect(await users.remove(userId)).toEqual([{ issuer: ISSUER, subject: 'big-2' }])
      expect(db.all()).toEqual([])
    })

    it('never deletes an identity or the profile while owner or other items remain', async () => {
      const userId = await seedUser('big-3')
      // Fail at every possible point: the first n calls pass, the rest are never applied.
      for (const passing of [0, 1, 2]) {
        db.applyForCall = (call) => (call <= passing ? Infinity : 0)
        await expect(users.remove(userId)).rejects.toThrow()
        expect(db.get(identityKey(userId, 'big-3'))).toBeDefined()
        expect(db.get({ pk: tableKeys.userPk(userId), sk: tableKeys.profileSk() })).toBeDefined()
      }
    })

    it('stops retrying once the overall deadline has passed, well before the Lambda timeout', async () => {
      const userId = await seedUser('big-4')
      // Every call "takes" 2.5 s on the injected clock and applies nothing.
      db.applyForCall = () => {
        clock += 2500
        return 0
      }
      const callsBefore = batches().length

      await expect(users.remove(userId)).rejects.toThrow(/unprocessed/i)

      // Far fewer than the 6 attempts the retry count alone would allow.
      expect(batches().length - callsBefore).toBeLessThan(6)
    })
  })
})

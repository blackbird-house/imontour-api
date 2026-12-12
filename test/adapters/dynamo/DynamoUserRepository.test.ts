import { BatchWriteItemCommand } from '@aws-sdk/client-dynamodb'
import { PutCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb'
import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoIdentityRepository } from '../../../src/adapters/dynamo/DynamoIdentityRepository.js'
import { DynamoUserRepository } from '../../../src/adapters/dynamo/DynamoUserRepository.js'
import { tableKeys } from '../../../src/adapters/dynamo/client.js'
import { FakeDynamo } from '../../helpers/fakeDynamo.js'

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
  /** When set, a call applies only the requests whose partition key passes (the rest come back unprocessed). */
  applyOnly?: (call: number, pk: string) => boolean

  /** How many TransactWriteItems calls to cancel (as DynamoDB does under throttling or conflict). */
  cancelTransactions = 0
  transactionCalls = 0

  override async send(command: { input: unknown }): Promise<unknown> {
    if (command instanceof TransactWriteCommand && command.input.TransactItems?.every((t) => t.Delete)) {
      this.transactionCalls++
      if (this.transactionCalls <= this.cancelTransactions) {
        throw Object.assign(new Error('Transaction cancelled'), { name: 'TransactionCanceledException' })
      }
    }
    if (!(command instanceof BatchWriteItemCommand)) return super.send(command)

    const input = command.input as unknown as BatchInput
    const [table, requests] = Object.entries(input.RequestItems)[0]!
    this.batchSizes.push(requests.length)
    if (this.applyOnly) {
      const keep = (r: unknown) =>
        this.applyOnly!(
          this.batchSizes.length,
          (r as { DeleteRequest: { Key: { pk: { S: string } } } }).DeleteRequest.Key.pk.S,
        )
      const done = requests.filter(keep)
      const rest = requests.filter((r) => !keep(r))
      if (done.length > 0) await super.send(new BatchWriteItemCommand({ RequestItems: { [table]: done } } as never))
      return { UnprocessedItems: rest.length > 0 ? { [table]: rest } : {} }
    }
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

const identityKey = (userId: string, subject: string) => ({
  pk: tableKeys.userPk(userId),
  sk: tableKeys.identitySk(ISSUER, subject),
})
const profileKey = (userId: string) => ({ pk: tableKeys.userPk(userId), sk: tableKeys.profileSk() })

/** A signed-up user with `devices` devices, each with its install owner item. */
async function seedUser(subject: string, devices: number) {
  const userId = await identities.resolveUserId({ issuer: ISSUER, subject, email: `${subject}@example.com` })
  for (let n = 0; n < devices; n++) {
    const installId = `install-${n}`
    const items = [
      { pk: tableKeys.userPk(userId), sk: tableKeys.deviceSk(installId), userId, installId },
      { pk: tableKeys.installPk(installId), sk: tableKeys.ownerSk(), userId },
    ]
    for (const Item of items) await db.client.send(new PutCommand({ TableName: TABLE, Item }))
  }
  return userId
}

describe('DynamoUserRepository.remove', () => {
  it('deletes everything, with no batch for a user without devices and no sleeping', async () => {
    const userId = await seedUser('sub-1', 0)

    const removed = await users.remove(userId)

    expect(removed).toEqual([{ issuer: ISSUER, subject: 'sub-1' }])
    expect(db.all()).toEqual([])
    expect(batches()).toEqual([])
    expect(db.transactionCalls).toBe(1)
    expect(sleeps).toEqual([])
  })

  it('removes the EMAIL# lookup item with the account, and leaves another user with the same email', async () => {
    const userId = await seedUser('sub-1', 0)
    const other = await identities.resolveUserId({ issuer: ISSUER, subject: 'sub-other', email: 'sub-1@example.com' })
    expect(db.all().filter((i) => i.pk === 'EMAIL#sub-1@example.com')).toHaveLength(2)

    await users.remove(userId)

    expect(
      db
        .all()
        .filter((i) => i.pk.startsWith('EMAIL#'))
        .map((i) => i.sk),
    ).toEqual([tableKeys.userPk(other)])
  })

  it('returns null for an unknown user', async () => {
    expect(await users.remove('nobody')).toBeNull()
  })

  it('retries unprocessed items with backoff until everything is deleted', async () => {
    const userId = await seedUser('sub-2', 3)
    // Throttled: one request per call, so the remaining ones come back as UnprocessedItems.
    db.applyPerCall = 1

    await users.remove(userId)

    expect(db.all()).toEqual([])
    expect(batches().length).toBeGreaterThan(1)
    // Two groups (install owners, then the rest), each with one first attempt that does not sleep.
    expect(sleeps.length).toBe(batches().length - 2)
    // Exponential: each wait's ceiling doubles, and jitter keeps it within [0, ceiling].
    sleeps.forEach((ms, i) => {
      expect(ms).toBeGreaterThanOrEqual(0)
      expect(ms).toBeLessThanOrEqual(50 * 2 ** i)
    })
  })

  it('retries only the items that were left, not the whole batch', async () => {
    const userId = await seedUser('sub-3', 2)
    db.applyPerCall = 1

    await users.remove(userId)

    // Install owners (2) then devices (2), one applied per call: 2, 1, then 2, 1.
    expect(batches()).toEqual([2, 1, 2, 1])
  })

  it('throws instead of returning when items are still unprocessed after the retries', async () => {
    const userId = await seedUser('sub-4', 2)
    db.applyPerCall = 0

    await expect(users.remove(userId)).rejects.toThrow(/unprocessed/i)

    // 1 first attempt + 5 retries, and the data is still there for the app's retry to finish.
    expect(batches()).toHaveLength(6)
    expect(sleeps).toHaveLength(5)
    expect(db.get(profileKey(userId))).toBeDefined()
  })

  it('can be called again after a failed deletion and finishes the job', async () => {
    const userId = await seedUser('sub-5', 2)
    db.applyPerCall = 0
    await expect(users.remove(userId)).rejects.toThrow()

    db.applyPerCall = Infinity
    const removed = await users.remove(userId)

    expect(removed).toEqual([{ issuer: ISSUER, subject: 'sub-5' }])
    expect(db.all()).toEqual([])
  })

  it('removes the reschedule mark, and a reminder row the tick wrote while the deletion ran', async () => {
    const userId = await seedUser('sub-6', 1)
    db.items.set(`RESCHEDULE\u0000USER#${userId}`, { pk: 'RESCHEDULE', sk: `USER#${userId}`, userId })
    // The push tick adds a ledger row after the deletion read the partition, before the profile goes.
    const send = db.send.bind(db)
    let added = false
    db.send = async (command: { input: unknown }) => {
      if (!added && command instanceof TransactWriteCommand) {
        added = true
        db.items.set(`USER#${userId}\u0000REMINDER#r1`, {
          pk: `USER#${userId}`,
          sk: 'REMINDER#r1',
          locArgs: ['3', 'Lisbon'],
        })
      }
      return send(command)
    }

    await users.remove(userId)

    expect(db.all()).toEqual([])
  })

  it("leaves another account's install owner item alone when its own device has expired (TTL race)", async () => {
    const userId = await seedUser('sub-7', 0)
    // A's device expired (this test's clock starts at 0); TTL already deleted its owner item, and
    // account B then registered the same install, so the owner item now names B.
    await db.client.send(
      new PutCommand({
        TableName: TABLE,
        Item: {
          pk: tableKeys.userPk(userId),
          sk: tableKeys.deviceSk('install-x'),
          installId: 'install-x',
          expiresAt: 0,
        },
      }),
    )
    const bOwner = {
      pk: tableKeys.installPk('install-x'),
      sk: tableKeys.ownerSk(),
      userId: 'user-b',
      expiresAt: 999_999,
    }
    await db.client.send(new PutCommand({ TableName: TABLE, Item: bOwner }))

    await users.remove(userId)

    expect(db.all()).toEqual([bOwner])
  })

  it('still removes the owner item of a device that has not expired, or that predates retention', async () => {
    const userId = await seedUser('sub-8', 0)
    for (const [installId, expiresAt] of [
      ['live', 999_999],
      ['legacy', undefined],
    ] as const) {
      await db.client.send(
        new PutCommand({
          TableName: TABLE,
          Item: { pk: tableKeys.userPk(userId), sk: tableKeys.deviceSk(installId), installId, expiresAt },
        }),
      )
      await db.client.send(
        new PutCommand({
          TableName: TABLE,
          Item: { pk: tableKeys.installPk(installId), sk: tableKeys.ownerSk(), userId },
        }),
      )
    }
    await users.remove(userId)
    expect(db.all()).toEqual([])
  })

  describe('partial failure across several batches', () => {
    const DEVICES = 30 // 30 devices + 30 install owners = 60 items in batches of 25, then the transaction

    it('uses several batches for a big account', async () => {
      const userId = await seedUser('big-0', DEVICES)
      await users.remove(userId)
      expect(batches()).toEqual([25, 5, 25, 5])
      expect(db.all()).toEqual([])
    })

    it('after the first batch succeeds and a later one fails, remove throws and a retry finishes everything', async () => {
      const userId = await seedUser('big-1', DEVICES)
      db.applyForCall = (call) => (call === 1 ? Infinity : 0)

      await expect(users.remove(userId)).rejects.toThrow(/unprocessed/i)

      // The identity and the profile are still readable, so a retry can still find the identities.
      expect(db.get(identityKey(userId, 'big-1'))).toBeDefined()
      expect(db.get(profileKey(userId))).toBeDefined()

      db.applyForCall = undefined
      const removed = await users.remove(userId)

      expect(removed).toEqual([{ issuer: ISSUER, subject: 'big-1' }])
      // Including the owner items, which live outside the user's partition.
      expect(db.all()).toEqual([])
    })

    it('leaves no install owner behind when the install-owner phase fails partway and is retried', async () => {
      const userId = await seedUser('big-6', DEVICES)
      // Call 1 applies fully. From call 2 on, only user-partition items (devices) can be applied;
      // INSTALL# owners stay unprocessed. With owners and devices mixed in one batch, the devices
      // would go while their owners stay; with owners in their own batches nothing can be deleted.
      db.applyOnly = (call, pk) => call === 1 || pk.startsWith('USER#')

      await expect(users.remove(userId)).rejects.toThrow(/unprocessed/i)

      // No device is gone while an install owner remains, so a retry can still derive every owner.
      expect(db.all().filter((i) => i.sk.startsWith('DEVICE#'))).toHaveLength(DEVICES)

      db.applyOnly = undefined
      await users.remove(userId)

      expect(db.all().filter((i) => i.pk.startsWith('INSTALL#'))).toEqual([])
      expect(db.all()).toEqual([])
    })

    it('keeps resolving the identity to the old user after a failure, so no new user is created', async () => {
      const userId = await seedUser('big-5', DEVICES)
      db.applyForCall = (call) => (call === 1 ? Infinity : 0)
      await expect(users.remove(userId)).rejects.toThrow()

      expect(await identities.resolveUserId({ issuer: ISSUER, subject: 'big-5' })).toBe(userId)

      db.applyForCall = undefined
      await users.remove(userId)
      expect(db.all()).toEqual([])
    })

    it('never deletes an identity, its owner or the profile before every other item is gone', async () => {
      const userId = await seedUser('big-3', DEVICES)
      // Fail at every possible point: the first n calls pass, the rest are never applied.
      for (const passing of [0, 1, 2]) {
        db.applyForCall = (call) => (call <= passing ? Infinity : 0)
        await expect(users.remove(userId)).rejects.toThrow()
        expect(db.get(identityKey(userId, 'big-3'))).toBeDefined()
        expect(db.get(profileKey(userId))).toBeDefined()
        expect(await identities.resolveUserId({ issuer: ISSUER, subject: 'big-3' })).toBe(userId)
      }
    })

    it('stops retrying once the overall deadline has passed, well before the Lambda timeout', async () => {
      const userId = await seedUser('big-4', DEVICES)
      // Every call "takes" 2.5 s on the injected clock and applies nothing.
      db.applyForCall = () => {
        clock += 2500
        return 0
      }

      await expect(users.remove(userId)).rejects.toThrow(/unprocessed/i)

      // Far fewer than the 6 attempts the retry count alone would allow.
      expect(batches().length).toBeLessThan(6)
    })
  })

  describe('the final transaction (identities, identity owners and profile)', () => {
    it('retries a cancelled transaction with backoff and ends with everything deleted', async () => {
      const userId = await seedUser('tx-1', 2)
      db.cancelTransactions = 1

      const removed = await users.remove(userId)

      expect(removed).toEqual([{ issuer: ISSUER, subject: 'tx-1' }])
      expect(db.all()).toEqual([])
      expect(db.transactionCalls).toBe(2)
      expect(sleeps).toHaveLength(1)
    })

    it('throws when the transaction is always cancelled, and the identities and profile stay readable', async () => {
      const userId = await seedUser('tx-2', 2)
      db.cancelTransactions = Infinity

      await expect(users.remove(userId)).rejects.toThrow(/cancelled/i)

      expect(db.transactionCalls).toBe(6)
      expect(db.get(identityKey(userId, 'tx-2'))).toBeDefined()
      expect(db.get(profileKey(userId))).toBeDefined()
      expect(await identities.resolveUserId({ issuer: ISSUER, subject: 'tx-2' })).toBe(userId)

      db.cancelTransactions = 0
      expect(await users.remove(userId)).toEqual([{ issuer: ISSUER, subject: 'tx-2' }])
      expect(db.all()).toEqual([])
    })
  })
})

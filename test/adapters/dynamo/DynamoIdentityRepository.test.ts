import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoIdentityRepository } from '../../../src/adapters/dynamo/DynamoIdentityRepository.js'
import { DynamoUserExportReader } from '../../../src/adapters/dynamo/DynamoUserExportReader.js'
import { DynamoUserRepository } from '../../../src/adapters/dynamo/DynamoUserRepository.js'
import { tableKeys } from '../../../src/adapters/dynamo/client.js'
import { FakeDynamo } from '../../helpers/fakeDynamo.js'
import { FixedClock, SequentialIds } from '../../helpers/fakePorts.js'

const TABLE = 'imontour-test'
const ISSUER = 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_test'

let db: FakeDynamo
let identities: DynamoIdentityRepository
let users: DynamoUserRepository

beforeEach(() => {
  db = new FakeDynamo()
  identities = new DynamoIdentityRepository(db.client, TABLE)
  users = new DynamoUserRepository(db.client, TABLE)
})

const ownerKey = (subject: string) => ({ pk: tableKeys.identityOwnerPk(ISSUER, subject), sk: tableKeys.ownerSk() })
const profiles = () => db.all().filter((i) => i.sk === tableKeys.profileSk())

describe('DynamoIdentityRepository.resolveUserId', () => {
  it('takes the new user id from the IdGenerator and the creation time from the Clock', async () => {
    const repo = new DynamoIdentityRepository(db.client, TABLE, { clock: new FixedClock(), ids: new SequentialIds() })
    const userId = await repo.resolveUserId({ issuer: ISSUER, subject: randomUUID() })

    expect(userId).toBe('id-1')
    expect(db.get({ pk: tableKeys.userPk('id-1'), sk: tableKeys.profileSk() })).toMatchObject({
      createdAt: '2026-12-11T09:00:00.000Z',
      updatedAt: '2026-12-11T09:00:00.000Z',
    })
  })

  it('creates one user, its identity item and the owner item on first sign-in', async () => {
    const subject = randomUUID()
    const userId = await identities.resolveUserId({ issuer: ISSUER, subject, email: 'a@example.com' })

    expect(db.get({ pk: tableKeys.userPk(userId), sk: tableKeys.profileSk() })).toMatchObject({
      userId,
      email: 'a@example.com',
    })
    expect(db.get({ pk: tableKeys.userPk(userId), sk: tableKeys.identitySk(ISSUER, subject) })).toMatchObject({
      userId,
      issuer: ISSUER,
      subject,
    })
    expect(db.get(ownerKey(subject))).toMatchObject({ userId })
  })

  it('writes the EMAIL# lookup item with the profile, normalised, and none without an email', async () => {
    const userId = await identities.resolveUserId({
      issuer: ISSUER,
      subject: randomUUID(),
      email: '  Ana@Example.COM ',
    })
    expect(db.get({ pk: 'EMAIL#ana@example.com', sk: tableKeys.userPk(userId) })).toMatchObject({ userId })

    await identities.resolveUserId({ issuer: ISSUER, subject: randomUUID() })
    await identities.resolveUserId({ issuer: ISSUER, subject: randomUUID(), email: '   ' })
    expect(db.all().filter((i) => i.pk.startsWith('EMAIL#'))).toHaveLength(1)
  })

  it('keeps one lookup item per user when two users share an email', async () => {
    const first = await identities.resolveUserId({ issuer: ISSUER, subject: randomUUID(), email: 'a@example.com' })
    const second = await identities.resolveUserId({ issuer: ISSUER, subject: randomUUID(), email: 'A@example.com' })
    const found = db.all().filter((i) => i.pk === 'EMAIL#a@example.com')
    expect(found.map((i) => i.sk).sort()).toEqual([tableKeys.userPk(first), tableKeys.userPk(second)].sort())
  })

  it('reads an existing identity with one strongly consistent GetItem on the owner key', async () => {
    const subject = randomUUID()
    const userId = await identities.resolveUserId({ issuer: ISSUER, subject })
    db.sent.length = 0

    expect(await identities.resolveUserId({ issuer: ISSUER, subject })).toBe(userId)
    expect(db.sent).toEqual([
      {
        name: 'GetCommand',
        input: expect.objectContaining({ TableName: TABLE, Key: ownerKey(subject), ConsistentRead: true }),
      },
    ])
  })

  it('gives concurrent first sign-ins for one identity a single user, and both get its id', async () => {
    const subject = randomUUID()
    const results = await Promise.all(
      Array.from({ length: 5 }, () => identities.resolveUserId({ issuer: ISSUER, subject })),
    )

    expect(new Set(results).size).toBe(1)
    const [userId] = results
    expect(profiles().map((p) => p.userId)).toEqual([userId])
    expect(db.all().filter((i) => i.sk === tableKeys.identitySk(ISSUER, subject))).toHaveLength(1)
    expect(db.get(ownerKey(subject))).toMatchObject({ userId })
  })

  it('keeps different identities apart', async () => {
    const [a, b] = await Promise.all([
      identities.resolveUserId({ issuer: ISSUER, subject: randomUUID() }),
      identities.resolveUserId({ issuer: ISSUER, subject: randomUUID() }),
    ])
    expect(a).not.toBe(b)
    expect(profiles()).toHaveLength(2)
  })

  it('rethrows a cancelled transaction when no owner exists afterwards', async () => {
    const subject = randomUUID()
    const original = db.send.bind(db)
    db.send = async (command) => {
      if (command.constructor.name === 'TransactWriteCommand') {
        throw Object.assign(new Error('conflict'), { name: 'TransactionCanceledException' })
      }
      return original(command)
    }
    await expect(identities.resolveUserId({ issuer: ISSUER, subject })).rejects.toThrow('conflict')
  })
})

describe('DynamoUserRepository.remove and the identity owner item', () => {
  it('deletes the owner item, so the next sign-in creates a new user', async () => {
    const subject = randomUUID()
    const userId = await identities.resolveUserId({ issuer: ISSUER, subject })

    expect(await users.remove(userId)).toEqual([{ issuer: ISSUER, subject }])
    expect(db.get(ownerKey(subject))).toBeUndefined()
    expect(db.all()).toEqual([])

    const again = await identities.resolveUserId({ issuer: ISSUER, subject })
    expect(again).not.toBe(userId)
    expect(profiles().map((p) => p.userId)).toEqual([again])
  })

  it('leaves other users and their owner items alone', async () => {
    const keep = randomUUID()
    const keptId = await identities.resolveUserId({ issuer: ISSUER, subject: keep })
    const goneId = await identities.resolveUserId({ issuer: ISSUER, subject: randomUUID() })

    await users.remove(goneId)
    expect(db.get(ownerKey(keep))).toMatchObject({ userId: keptId })
    expect(await identities.resolveUserId({ issuer: ISSUER, subject: keep })).toBe(keptId)
  })
})

describe('DynamoUserExportReader and the identity owner item', () => {
  it('exports the identity once and nothing from the owner item', async () => {
    const subject = randomUUID()
    const userId = await identities.resolveUserId({ issuer: ISSUER, subject, email: 'export@example.com' })

    const exports = await new DynamoUserExportReader(db.client, TABLE).findByEmail('export@example.com')
    expect(exports).toHaveLength(1)
    expect(exports[0]).toMatchObject({ user: { id: userId }, identities: [{ issuer: ISSUER, subject }] })
  })
})

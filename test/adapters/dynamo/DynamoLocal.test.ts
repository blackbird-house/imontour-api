/**
 * The Dynamo adapters against real DynamoDB Local: conditions, transactions, consistent reads and
 * batch deletes behave as DynamoDB does, not as the in-memory fake models them. Skipped (with a
 * message) when DynamoDB Local is not running; see `test/helpers/dynamoLocal.ts`.
 */

import { randomUUID } from 'node:crypto'
import { GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DynamoAnnouncementStore } from '../../../src/adapters/dynamo/DynamoAnnouncementStore.js'
import { DynamoDeviceRepository } from '../../../src/adapters/dynamo/DynamoDeviceRepository.js'
import { DynamoIdentityRepository } from '../../../src/adapters/dynamo/DynamoIdentityRepository.js'
import { DynamoTripRepository } from '../../../src/adapters/dynamo/DynamoTripRepository.js'
import { DynamoUsedTokenStore } from '../../../src/adapters/dynamo/DynamoUsedTokenStore.js'
import { DynamoUserExportReader } from '../../../src/adapters/dynamo/DynamoUserExportReader.js'
import { DynamoUserRepository } from '../../../src/adapters/dynamo/DynamoUserRepository.js'
import { tableKeys } from '../../../src/adapters/dynamo/client.js'
import { StaleRevisionError } from '../../../src/domain/trips/errors.js'
import { CURRENT_SCHEMA_VERSION, newTrip } from '../../../src/domain/trips/Trip.js'
import type { DeviceInput } from '../../../src/domain/devices/Device.js'
import { createLocalTable, dynamoLocalAvailable, type LocalTable } from '../../helpers/dynamoLocal.js'

const ISSUER = 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_test'
const device: DeviceInput = {
  apnsToken: 'a'.repeat(64),
  bundleId: 'com.test.imontour',
  apnsEnvironment: 'development',
  platform: 'ios',
  appVersion: '1.0',
  locale: 'en',
  timeZone: 'UTC',
  lastActiveAt: '2026-12-10T08:00:00Z',
  preferences: {},
}
const tripInput = (name: string) => ({ schemaVersion: CURRENT_SCHEMA_VERSION, name, destinations: [] })

describe.skipIf(!dynamoLocalAvailable)('Dynamo adapters on DynamoDB Local', () => {
  let t: LocalTable
  beforeAll(async () => {
    t = await createLocalTable()
  })
  afterAll(async () => {
    await t?.drop()
  })

  const partition = async (userId: string) =>
    (
      await t.db.send(
        new QueryCommand({
          TableName: t.tableName,
          KeyConditionExpression: 'pk = :pk',
          ExpressionAttributeValues: { ':pk': tableKeys.userPk(userId) },
          ConsistentRead: true,
        }),
      )
    ).Items ?? []

  describe('DynamoIdentityRepository', () => {
    it('makes one user when the same first sign-in arrives many times at once', async () => {
      const repo = new DynamoIdentityRepository(t.db, t.tableName)
      const identity = { issuer: ISSUER, subject: randomUUID() }
      const ids = await Promise.all(Array.from({ length: 8 }, () => repo.resolveUserId(identity)))

      expect(new Set(ids).size).toBe(1)
      expect((await partition(ids[0]!)).map((i) => i.sk).sort()).toEqual(
        [tableKeys.profileSk(), tableKeys.identitySk(ISSUER, identity.subject)].sort(),
      )
    })

    it('gives two accounts two users', async () => {
      const repo = new DynamoIdentityRepository(t.db, t.tableName)
      const [a, b] = await Promise.all([
        repo.resolveUserId({ issuer: ISSUER, subject: randomUUID() }),
        repo.resolveUserId({ issuer: ISSUER, subject: randomUUID() }),
      ])
      expect(a).not.toBe(b)
    })
  })

  describe('DynamoUsedTokenStore', () => {
    it('lets exactly one of several concurrent claims of the same token win', async () => {
      const store = new DynamoUsedTokenStore(t.db, t.tableName)
      const token = `eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.${Buffer.from(randomUUID()).toString('base64url')}`
      const results = await Promise.all(Array.from({ length: 6 }, () => store.claim(token)))
      expect(results.filter(Boolean)).toHaveLength(1)
    })
  })

  describe('DynamoTripRepository', () => {
    it('creates, reads, renames, replaces with a revision check, and removes a trip', async () => {
      const repo = new DynamoTripRepository(t.db, t.tableName)
      const user = randomUUID()
      const trip = newTrip(randomUUID(), tripInput('Lisbon'), new Date('2026-12-01T10:00:00Z'))
      await repo.create(user, trip)

      expect(await repo.get(user, trip.id)).toMatchObject({ id: trip.id, name: 'Lisbon', revision: 1 })

      const renamed = await repo.rename(user, trip.id, 'Porto', new Date('2026-12-02T10:00:00Z'), 1)
      expect(renamed).toMatchObject({ name: 'Porto', revision: 2 })

      await expect(repo.replace(user, trip.id, 1, tripInput('Stale'), new Date())).rejects.toBeInstanceOf(
        StaleRevisionError,
      )
      const replaced = await repo.replace(user, trip.id, 2, tripInput('Faro'), new Date('2026-12-03T10:00:00Z'))
      expect(replaced).toMatchObject({ name: 'Faro', revision: 3 })

      expect(await repo.remove(user, trip.id)).toBe(true)
      expect(await repo.get(user, trip.id)).toBeNull()
      expect(await repo.remove(user, trip.id)).toBe(false)
    })

    it('lists newest first across pages from lsi1, and an updated old trip jumps to the front', async () => {
      const repo = new DynamoTripRepository(t.db, t.tableName)
      const userId = randomUUID()
      const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n))
      const ids = [] as string[]
      for (let n = 0; n < 5; n++) {
        const trip = newTrip(randomUUID(), tripInput(`Trip ${n}`), at(n))
        await repo.create(userId, trip)
        ids.push(trip.id)
      }
      const walk = async (limit: number, afterFirst?: () => Promise<unknown>) => {
        const seen: string[][] = []
        let cursor: string | undefined
        do {
          const page = await repo.list(userId, { limit, cursor })
          seen.push(page.items.map((x) => x.id))
          cursor = page.nextCursor ?? undefined
          if (seen.length === 1) await afterFirst?.()
        } while (cursor)
        return seen
      }
      expect(await walk(2)).toEqual([[ids[4], ids[3]], [ids[2], ids[1]], [ids[0]]])

      await repo.rename(userId, ids[0]!, 'bumped', at(100))
      expect((await repo.list(userId, { limit: 2 })).items.map((x) => x.id)).toEqual([ids[0], ids[4]])

      // Updating a trip not yet seen, between pages: nothing repeats, nothing is lost behind the cursor.
      const seen = (await walk(2, () => repo.rename(userId, ids[1]!, 'again', at(200)))).flat()
      expect(new Set(seen).size).toBe(seen.length)
      expect(seen).toEqual([ids[0], ids[4], ids[3], ids[2]])
    })

    it("lists only the caller's trips", async () => {
      const repo = new DynamoTripRepository(t.db, t.tableName)
      const [a, b] = [randomUUID(), randomUUID()]
      const mine = newTrip(randomUUID(), tripInput('Mine'), new Date())
      await repo.create(a, mine)
      await repo.create(b, newTrip(randomUUID(), tripInput('Theirs'), new Date()))

      const page = await repo.list(a, { limit: 10 })
      expect(page.items.map((x) => x.id)).toEqual([mine.id])
      expect(page.nextCursor).toBeNull()
    })
  })

  describe('DynamoDeviceRepository', () => {
    it('moves a device to the account that registers the same install last', async () => {
      const repo = new DynamoDeviceRepository(t.db, t.tableName)
      const [first, second, install] = [randomUUID(), randomUUID(), randomUUID()]

      await repo.upsert(first, install, device)
      await repo.upsert(second, install, { ...device, appVersion: '2.0' })

      expect((await partition(first)).filter((i) => i.sk.startsWith('DEVICE#'))).toEqual([])
      expect((await partition(second)).filter((i) => i.sk.startsWith('DEVICE#'))).toHaveLength(1)
      expect(await repo.getPushTarget(second, install)).not.toBeNull()
      expect(await repo.getPushTarget(first, install)).toBeNull()
    })
  })

  describe('DynamoAnnouncementStore', () => {
    it('limits, stores, pages the audience, moves its cursor and records each send once', async () => {
      const store = new DynamoAnnouncementStore(t.db, t.tableName)
      const devices = new DynamoDeviceRepository(t.db, t.tableName)
      const userId = randomUUID()
      const install = randomUUID()
      await devices.upsert(userId, install, { ...device, preferences: { announcements: true } })

      const now = new Date()
      const announcement = { id: randomUUID(), title: { en: 'T' }, body: { en: 'B' }, sendAt: now }
      expect(await store.create(announcement, now)).toEqual({ accepted: true })
      expect(await store.create({ ...announcement, id: randomUUID() }, now)).toMatchObject({ accepted: false })

      expect((await store.audience(null)).members.map((m) => m.installId)).toContain(install)
      expect((await store.audience(install)).members.map((m) => m.installId)).not.toContain(install)

      await store.advance(announcement, install)
      expect(await store.due(now)).toEqual([expect.objectContaining({ id: announcement.id, afterInstallId: install })])

      expect(await store.claimSend(announcement.id, install, now)).toBe(true)
      expect(await store.claimSend(announcement.id, install, now)).toBe(false)
      await store.unclaimSend(announcement.id, install)
      expect(await store.claimSend(announcement.id, install, now)).toBe(true)

      await store.markStuck(announcement, install, 2)
      expect(await store.due(now)).toEqual([expect.objectContaining({ stuck: { installId: install, attempts: 2 } })])

      await store.remove(announcement)
      await store.advance(announcement, install)
      expect(await store.due(now)).toEqual([])
    })
  })

  describe('account deletion and export', () => {
    it('exports a user whole, then deletes every item they own, including the owner items outside their partition', async () => {
      const identities = new DynamoIdentityRepository(t.db, t.tableName)
      const users = new DynamoUserRepository(t.db, t.tableName)
      const trips = new DynamoTripRepository(t.db, t.tableName)
      const devices = new DynamoDeviceRepository(t.db, t.tableName)
      const reader = new DynamoUserExportReader(t.db, t.tableName)

      const email = `${randomUUID()}@example.com`
      const identity = { issuer: ISSUER, subject: randomUUID() }
      const userId = await identities.resolveUserId({ ...identity, email })
      const install = randomUUID()
      await devices.upsert(userId, install, device)
      // More than one 25-item batch, so deletion has to loop.
      for (let n = 0; n < 30; n++) await trips.create(userId, newTrip(randomUUID(), tripInput(`T${n}`), new Date()))

      const [exported] = await reader.findByEmail(email.toUpperCase())
      expect(exported!.user.id).toBe(userId)
      expect(exported!.trips).toHaveLength(30)
      expect(exported!.devices).toHaveLength(1)

      expect(await users.remove(userId)).toEqual([identity])

      expect(await partition(userId)).toEqual([])
      expect(await reader.findByEmail(email)).toEqual([])
      expect(await ownerItem(t, tableKeys.identityOwnerPk(identity.issuer, identity.subject))).toBeUndefined()
      expect(await ownerItem(t, tableKeys.installPk(install))).toBeUndefined()
      expect(await users.get(userId)).toBeNull()
    })
  })
})

async function ownerItem(t: LocalTable, pk: string) {
  return (await t.db.send(new GetCommand({ TableName: t.tableName, Key: { pk, sk: 'OWNER' }, ConsistentRead: true })))
    .Item
}

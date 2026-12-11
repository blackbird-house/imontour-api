import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoUserExportReader } from '../../../src/adapters/dynamo/DynamoUserExportReader.js'
import { FakeDynamo } from '../../helpers/fakeDynamo.js'

const TABLE = 'imontour-test'
const EMAIL = 'ana@example.com'

let db: FakeDynamo
let service: DynamoUserExportReader

const profile = (userId: string, email = EMAIL) => ({
  pk: `USER#${userId}`,
  sk: 'PROFILE',
  userId,
  displayName: userId,
  email,
  locale: 'en',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
})
const lookup = (userId: string, email = EMAIL) => ({
  pk: `EMAIL#${email.trim().toLowerCase()}`,
  sk: `USER#${userId}`,
  userId,
})
const trip = (userId: string, n: number) => ({
  pk: `USER#${userId}`,
  sk: `TRIP#t${String(n).padStart(3, '0')}`,
  tripId: `t${String(n).padStart(3, '0')}`,
  name: `Trip ${n}`,
  schemaVersion: 1,
  revision: 1,
  destinations: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
})
const put = (...items: (Record<string, unknown> & { pk: string; sk: string })[]) =>
  items.forEach((i) => db.items.set(`${i.pk}\u0000${i.sk}`, i))

beforeEach(() => {
  db = new FakeDynamo()
  service = new DynamoUserExportReader(db.client, TABLE)
})

describe('DynamoUserExportReader', () => {
  it('exports a user with identity, trips and devices, and reads them with a Query, not a table scan', async () => {
    put(
      profile('u1'),
      lookup('u1'),
      lookup('u2', 'other@example.com'),
      { pk: 'USER#u1', sk: 'IDENTITY#apple#sub1', issuer: 'apple', subject: 'sub1' },
      trip('u1', 1),
      profile('u2', 'other@example.com'),
      trip('u2', 1),
    )
    const [result, ...rest] = await service.findByEmail('Ana@Example.com')
    expect(rest).toEqual([])
    expect(result!.user).toMatchObject({ id: 'u1', email: EMAIL, displayName: 'u1', locale: 'en' })
    expect(result!.identities).toEqual([{ issuer: 'apple', subject: 'sub1' }])
    expect(result!.trips.map((t) => t.id)).toEqual(['t001'])
    expect(result!.devices).toEqual([])
    expect(db.sent.map((s) => s.name)).toEqual(['QueryCommand', 'QueryCommand'])
  })

  it('exports a user whose items span several pages whole', async () => {
    put(profile('u1'), lookup('u1'), ...Array.from({ length: 12 }, (_, i) => trip('u1', i + 1)), trip('u2', 1))
    db.pageSize = 5
    const [result] = await service.findByEmail(EMAIL)
    expect(result!.trips).toHaveLength(12)
    expect(db.sent.filter((s) => s.name === 'QueryCommand').length).toBeGreaterThan(1)
  })

  it('finds two users with the same email with one Query on the EMAIL# partition, and never scans', async () => {
    put(
      profile('u1'),
      lookup('u1'),
      profile('u2'),
      lookup('u2'),
      profile('u3', 'other@example.com'),
      lookup('u3', 'other@example.com'),
    )
    const results = await service.findByEmail('  Ana@Example.com ')
    expect(results.map((r) => r.user.id).sort()).toEqual(['u1', 'u2'])
    const names = db.sent.map((s) => s.name)
    expect(names).not.toContain('ScanCommand')
    const lookups = db.sent.filter(
      (s) => (s.input.ExpressionAttributeValues as Record<string, string>)[':pk'] === 'EMAIL#ana@example.com',
    )
    expect(lookups).toHaveLength(1)
  })

  it('follows every page of the EMAIL# partition', async () => {
    const ids = Array.from({ length: 7 }, (_, i) => `u${i}`)
    put(...ids.flatMap((id) => [profile(id), lookup(id)]))
    db.pageSize = 3
    const results = await service.findByEmail(EMAIL)
    expect(results.map((r) => r.user.id).sort()).toEqual(ids)
  })

  it('returns nothing for an unknown email, and skips a lookup item whose profile is gone', async () => {
    put(lookup('ghost'))
    expect(await service.findByEmail(EMAIL)).toEqual([])
    expect(await service.findByEmail('nobody@example.com')).toEqual([])
  })
})

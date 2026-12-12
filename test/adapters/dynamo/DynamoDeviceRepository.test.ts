import { describe, expect, it } from 'vitest'
import { DynamoDeviceRepository } from '../../../src/adapters/dynamo/DynamoDeviceRepository.js'
import type { DeviceInput } from '../../../src/domain/devices/Device.js'
import { FakeDynamo } from '../../helpers/fakeDynamo.js'
import { FixedClock } from '../../helpers/fakePorts.js'

const TABLE = 'imontour-test'

const input: DeviceInput = {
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

describe('DynamoDeviceRepository clock', () => {
  it('stamps createdAt and updatedAt from the Clock on a first registration', async () => {
    const db = new FakeDynamo()
    const clock = new FixedClock()
    const repo = new DynamoDeviceRepository(db.client, TABLE, clock)

    const device = await repo.upsert('user-1', 'install-1', input)
    expect(device).toMatchObject({
      createdAt: '2026-12-11T09:00:00.000Z',
      updatedAt: '2026-12-11T09:00:00.000Z',
      lastActiveAt: '2026-12-10T08:00:00.000Z',
    })
  })
})

describe('DynamoDeviceRepository reminder rescheduling', () => {
  const marked = (db: FakeDynamo) =>
    db
      .all()
      .filter((i) => i.pk === 'RESCHEDULE')
      .map((i) => i.userId)
      .sort()

  it('marks the user in the same transaction as the upsert', async () => {
    const db = new FakeDynamo()
    await new DynamoDeviceRepository(db.client, TABLE, new FixedClock()).upsert('user-1', 'install-1', input)
    expect(marked(db)).toEqual(['user-1'])
    const write = db.sent.find((c) => c.name === 'TransactWriteCommand')!
    expect(JSON.stringify(write.input)).toContain('RESCHEDULE')
  })

  it('marks both accounts when an install moves, so the old one drops its reminders', async () => {
    const db = new FakeDynamo()
    const repo = new DynamoDeviceRepository(db.client, TABLE, new FixedClock())
    await repo.upsert('user-1', 'install-1', input)
    db.items.clear()
    db.items.set('INSTALL#install-1\u0000OWNER', { pk: 'INSTALL#install-1', sk: 'OWNER', userId: 'user-1' })
    await repo.upsert('user-2', 'install-1', input)
    expect(marked(db)).toEqual(['user-1', 'user-2'])
  })

  it('marks the user when a device is removed, and no one when nothing was removed', async () => {
    const db = new FakeDynamo()
    const repo = new DynamoDeviceRepository(db.client, TABLE, new FixedClock())
    await repo.upsert('user-1', 'install-1', input)
    db.items.delete('RESCHEDULE\u0000USER#user-1')
    await repo.remove('user-2', 'install-1')
    expect(marked(db)).toEqual([])
    await repo.remove('user-1', 'install-1')
    expect(marked(db)).toEqual(['user-1'])
  })
})

describe('DynamoDeviceRepository retention (90 days by TTL)', () => {
  const DAY = 24 * 60 * 60 * 1000
  const epoch = (d: Date) => Math.floor(d.getTime() / 1000)

  it('sets expiresAt 90 days after the upsert on the device and its owner item, and moves it on', async () => {
    const db = new FakeDynamo()
    const clock = new FixedClock()
    const repo = new DynamoDeviceRepository(db.client, TABLE, clock)
    await repo.upsert('user-1', 'install-1', input)
    const in90 = epoch(new Date(clock.now().getTime() + 90 * DAY))
    expect(db.get({ pk: 'USER#user-1', sk: 'DEVICE#install-1' })!.expiresAt).toBe(in90)
    expect(db.get({ pk: 'INSTALL#install-1', sk: 'OWNER' })!.expiresAt).toBe(in90)

    clock.advance(10 * DAY)
    await repo.upsert('user-1', 'install-1', input)
    expect(db.get({ pk: 'USER#user-1', sk: 'DEVICE#install-1' })!.expiresAt).toBe(in90 + 10 * 24 * 60 * 60)
    expect(db.get({ pk: 'INSTALL#install-1', sk: 'OWNER' })!.expiresAt).toBe(in90 + 10 * 24 * 60 * 60)
  })

  it('hides a device one second past expiresAt, before TTL has deleted it', async () => {
    const db = new FakeDynamo()
    const clock = new FixedClock()
    const repo = new DynamoDeviceRepository(db.client, TABLE, clock)
    await repo.upsert('user-1', 'install-1', input)
    clock.advance(90 * DAY - 1000)
    expect(await repo.get('user-1', 'install-1')).not.toBeNull()
    clock.advance(2000)
    expect(await repo.get('user-1', 'install-1')).toBeNull()
    expect(await repo.getPushTarget('user-1', 'install-1')).toBeNull()
    expect(db.get({ pk: 'USER#user-1', sk: 'DEVICE#install-1' })).toBeDefined()
  })

  it('keeps a device written before retention (no expiresAt) live until its next upsert', async () => {
    const db = new FakeDynamo()
    const clock = new FixedClock()
    const repo = new DynamoDeviceRepository(db.client, TABLE, clock)
    await repo.upsert('user-1', 'install-1', input)
    delete db.get({ pk: 'USER#user-1', sk: 'DEVICE#install-1' })!.expiresAt
    clock.advance(365 * DAY)
    expect(await repo.get('user-1', 'install-1')).not.toBeNull()
  })

  it('does not count expired devices toward the cap, and a returning install starts afresh', async () => {
    const db = new FakeDynamo()
    const clock = new FixedClock()
    const repo = new DynamoDeviceRepository(db.client, TABLE, clock)
    // The expired ones claim a later lastActiveAt, so if they still counted the cap would drop the live ones.
    for (let i = 0; i < 20; i++) {
      await repo.upsert('user-1', `old-${i}`, { ...input, lastActiveAt: '2030-01-01T00:00:00Z' })
    }
    clock.advance(91 * DAY)
    for (let i = 0; i < 19; i++) await repo.upsert('user-1', `new-${i}`, input)
    // 19 live devices: the 20th live one fits without dropping any of them.
    const back = await repo.upsert('user-1', 'old-0', input)
    expect(back.createdAt).toBe(clock.now().toISOString())
    for (let i = 0; i < 19; i++) expect(await repo.get('user-1', `new-${i}`)).not.toBeNull()
    expect(await repo.get('user-1', 'old-0')).not.toBeNull()
  })
})

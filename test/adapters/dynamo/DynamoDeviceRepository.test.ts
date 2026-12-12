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

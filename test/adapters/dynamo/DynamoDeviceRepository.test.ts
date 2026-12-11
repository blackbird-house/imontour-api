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
  // FakeDynamo only models `attribute_not_exists(pk)` conditions, so this covers a first registration;
  // re-registration (the `userId = :previous` condition) waits for DynamoDB Local (Phase 4).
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

import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDeviceRepo, MAX_DEVICES_PER_USER, type DeviceRepo } from '../../src/repo/devices.js'
import type { DeviceInput } from '../../src/schemas/device.js'
import { createTestSchema, insertUser, stopTestDatabase } from '../helpers/db.js'

const TOPIC = 'com.blackbird.imontour.dev'
const ISO = /^\d{4}-\d{2}-\d{2}T.*Z$/

function input(overrides: Partial<DeviceInput> = {}): DeviceInput {
  return {
    bundleId: TOPIC,
    apnsToken: 'a1b2c3d4',
    apnsEnvironment: 'development',
    platform: 'ios',
    appVersion: '0.7.0',
    locale: 'en-GB',
    timeZone: 'Europe/London',
    lastActiveAt: '2026-12-01T09:30:00.000Z',
    preferences: { tripReminders: true, tripStartLeadDays: 3, announcements: false, localReminderTripId: null },
    ...overrides,
  }
}

describe('device repository', () => {
  let ctx: Awaited<ReturnType<typeof createTestSchema>>
  let devices: DeviceRepo
  const newUser = () => insertUser(ctx.db, ctx.schema)

  beforeAll(async () => {
    ctx = await createTestSchema()
    devices = createDeviceRepo(ctx.db, ctx.schema)
  })

  afterAll(async () => {
    await ctx.drop()
    await stopTestDatabase()
  })

  it('upserts a device and returns the stored record with createdAt and updatedAt', async () => {
    const user = await newUser()
    const body = input({ preferences: { tripReminders: true, someFutureKey: 'kept', count: 2, gone: null } })
    expect(await devices.upsert(user, randomUUID(), body)).toEqual({
      ...body,
      createdAt: expect.stringMatching(ISO),
      updatedAt: expect.stringMatching(ISO),
    })
  })

  it('a second upsert of the same installId updates in place and keeps createdAt', async () => {
    const user = await newUser()
    const installId = randomUUID()
    const first = await devices.upsert(user, installId, input())
    await new Promise((r) => setTimeout(r, 5))
    const second = await devices.upsert(user, installId, input({ apnsToken: 'ffee', appVersion: '0.8.0' }))

    expect(second).toMatchObject({ apnsToken: 'ffee', appVersion: '0.8.0', createdAt: first.createdAt })
    expect(second.updatedAt > first.updatedAt).toBe(true)
    const rows = await ctx.db`select 1 from ${ctx.db(ctx.schema)}.devices where install_id = ${installId}`
    expect(rows).toHaveLength(1)
  })

  it('the same installId upserted by another user moves to that user', async () => {
    const first = await newUser()
    const second = await newUser()
    const installId = randomUUID()
    await devices.upsert(first, installId, input({ apnsToken: 'aa' }))
    await devices.upsert(second, installId, input({ apnsToken: 'bb' }))

    expect(await devices.getPushTarget(first, installId)).toBeNull()
    await devices.remove(first, installId)
    expect(await devices.getPushTarget(second, installId)).toEqual({
      token: 'bb',
      environment: 'development',
      topic: TOPIC,
    })
  })

  it("remove deletes only the caller's own record and is a no-op otherwise", async () => {
    const owner = await newUser()
    const other = await newUser()
    const installId = randomUUID()
    await devices.upsert(owner, installId, input())

    await devices.remove(other, installId)
    expect(await devices.getPushTarget(owner, installId)).not.toBeNull()
    await expect(devices.remove(owner, randomUUID())).resolves.toBeUndefined()

    await devices.remove(owner, installId)
    expect(await devices.getPushTarget(owner, installId)).toBeNull()
    await expect(devices.remove(owner, installId)).resolves.toBeUndefined()
  })

  it('remove with a token only deletes a record that still holds that token', async () => {
    const owner = await newUser()
    const installId = randomUUID()
    await devices.upsert(owner, installId, input({ apnsToken: 'aa11' }))
    // The app re-registered with a new token while a push to the old one was failing.
    await devices.upsert(owner, installId, input({ apnsToken: 'bb22' }))
    await devices.remove(owner, installId, 'aa11')
    expect(await devices.getPushTarget(owner, installId)).toMatchObject({ token: 'bb22' })
    await devices.remove(owner, installId, 'bb22')
    expect(await devices.getPushTarget(owner, installId)).toBeNull()
  })

  it('getPushTarget returns token, environment and topic for the owner and null for anyone else', async () => {
    const owner = await newUser()
    const other = await newUser()
    const installId = randomUUID()
    await devices.upsert(
      owner,
      installId,
      input({ apnsToken: 'abcdef', apnsEnvironment: 'production', bundleId: 'com.blackbird.imontour' }),
    )

    expect(await devices.getPushTarget(owner, installId)).toEqual({
      token: 'abcdef',
      environment: 'production',
      topic: 'com.blackbird.imontour',
    })
    expect(await devices.getPushTarget(other, installId)).toBeNull()
    expect(await devices.getPushTarget(owner, randomUUID())).toBeNull()
  })

  it('keeps at most 20 devices per user, dropping the least recently active, never the one just written', async () => {
    expect(MAX_DEVICES_PER_USER).toBe(20)
    const user = await newUser()
    // Device i is active on day i + 2, so ids[0] is the oldest of the first 20.
    const ids = Array.from({ length: MAX_DEVICES_PER_USER }, () => randomUUID())
    for (const [i, id] of ids.entries()) {
      const day = String(i + 2).padStart(2, '0')
      await devices.upsert(user, id, input({ lastActiveAt: `2026-11-${day}T09:00:00.000Z` }))
    }
    // The 21st is older than all of them, yet it is the one just written.
    const newest = randomUUID()
    await devices.upsert(user, newest, input({ lastActiveAt: '2026-11-01T09:00:00.000Z' }))

    const rows = await ctx.db<{ install_id: string }[]>`
      select install_id from ${ctx.db(ctx.schema)}.devices where user_id = ${user}`
    const kept = rows.map((r) => r.install_id)
    expect(kept).toHaveLength(MAX_DEVICES_PER_USER)
    expect(kept).toContain(newest)
    expect(kept).not.toContain(ids[0])
    expect(kept).toEqual(expect.arrayContaining(ids.slice(1)))
  })

  it('deleting the user deletes their devices', async () => {
    const user = await newUser()
    const other = await newUser()
    const mine = randomUUID()
    const theirs = randomUUID()
    await devices.upsert(user, mine, input())
    await devices.upsert(other, theirs, input())

    await ctx.db`delete from ${ctx.db(ctx.schema)}.users where id = ${user}`

    const left = await ctx.db`select 1 from ${ctx.db(ctx.schema)}.devices where user_id = ${user}`
    expect(left).toHaveLength(0)
    expect(await devices.getPushTarget(other, theirs)).not.toBeNull()
  })
})

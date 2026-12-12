/**
 * The announcement tool end to end below HTTP: the create use case and the tick's send step, over the real
 * DynamoDB adapters on FakeDynamo, with a fake sender.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoAnnouncementStore } from '../../../src/adapters/dynamo/DynamoAnnouncementStore.js'
import { DynamoDeviceRepository } from '../../../src/adapters/dynamo/DynamoDeviceRepository.js'
import { DynamoUserRepository } from '../../../src/adapters/dynamo/DynamoUserRepository.js'
import type { PushSender } from '../../../src/application/ports/PushSender.js'
import { AnnouncementRateLimitedError } from '../../../src/application/push/Announcements.js'
import { CreateAnnouncement, type CreateAnnouncementInput } from '../../../src/application/push/CreateAnnouncement.js'
import { SendAnnouncements } from '../../../src/application/push/SendAnnouncements.js'
import type { DeviceInput } from '../../../src/domain/devices/Device.js'
import type { PushMessage, PushResult, PushTarget } from '../../../src/domain/devices/Push.js'
import { InvalidAnnouncementError } from '../../../src/domain/push/Announcement.js'
import { FakeDynamo } from '../../helpers/fakeDynamo.js'
import { FixedClock, SequentialIds } from '../../helpers/fakePorts.js'
import { StepBudget } from '../../helpers/fakeReminderLedger.js'

const TABLE = 't'
const DAY = 24 * 60 * 60 * 1000

class FakeSender implements PushSender {
  readonly sent: { target: PushTarget; message: PushMessage }[] = []
  next: PushResult[] = []
  async send(target: PushTarget, message: PushMessage): Promise<PushResult> {
    this.sent.push({ target, message })
    return this.next.shift() ?? { kind: 'delivered' }
  }
}

let db: FakeDynamo
let clock: FixedClock
let devices: DynamoDeviceRepository
let store: DynamoAnnouncementStore
let sender: FakeSender
let create: CreateAnnouncement

beforeEach(() => {
  db = new FakeDynamo()
  clock = new FixedClock(new Date('2027-03-01T12:00:00Z'))
  devices = new DynamoDeviceRepository(db.client, TABLE, clock)
  store = new DynamoAnnouncementStore(db.client, TABLE, clock)
  sender = new FakeSender()
  create = new CreateAnnouncement(store, clock, new SequentialIds())
})

const register = (installId: string, over: Partial<DeviceInput> = {}, userId = `user-${installId}`) =>
  devices.upsert(userId, installId, {
    apnsToken: `token${installId}`,
    bundleId: 'com.example.imontour',
    apnsEnvironment: 'production',
    platform: 'ios',
    appVersion: '1.2.0',
    locale: 'en-GB',
    timeZone: 'Europe/London',
    lastActiveAt: '2027-03-01T08:00:00.000Z',
    preferences: { announcements: true },
    ...over,
  })

const input = (over: Partial<CreateAnnouncementInput> = {}): CreateAnnouncementInput => ({
  title: { en: 'News', 'pt-BR': 'Novidades' },
  body: { en: 'Something new', 'pt-BR': 'Algo novo' },
  dryRun: false,
  ...over,
})

const tick = (budget = new StepBudget()) => new SendAnnouncements(store, devices, sender, clock, budget).execute()
const tokens = () => sender.sent.map((s) => s.target.token).sort()
const items = (pk: string) => db.all().filter((i) => i.pk === pk)

describe('CreateAnnouncement', () => {
  it('counts the devices the filters reach, and a dry run stores and sends nothing', async () => {
    await register('a')
    await register('b', { platform: 'macos' })
    await register('c', { appVersion: '1.0.0' })
    await register('d', { locale: 'fr-FR' })
    await register('e', { preferences: { announcements: false } })
    const before = db.all().length

    const result = await create.execute(
      input({ dryRun: true, platforms: ['ios'], minAppVersion: '1.1', locales: ['en'] }),
    )
    expect(result).toEqual({ dryRun: true, devices: 1 })
    expect(db.all()).toHaveLength(before)
    await tick()
    expect(sender.sent).toEqual([])
  })

  it('refuses a second announcement within 24 hours, saying when the next is allowed; dry runs still work', async () => {
    await create.execute(input())
    clock.advance(DAY - 60_000)
    const err = await create.execute(input()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AnnouncementRateLimitedError)
    expect((err as AnnouncementRateLimitedError).retryAfterSeconds).toBe(60)
    expect(items('ANNOUNCEMENT')).toHaveLength(1)
    await expect(create.execute(input({ dryRun: true }))).resolves.toMatchObject({ dryRun: true })

    clock.advance(60_000)
    await expect(create.execute(input())).resolves.toMatchObject({ dryRun: false })
  })

  it('lets only one of two concurrent requests through', async () => {
    const results = await Promise.allSettled([create.execute(input()), create.execute(input())])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(items('ANNOUNCEMENT')).toHaveLength(1)
  })

  it('refuses a send time more than 30 days ahead, without using up the daily announcement', async () => {
    const sendAt = new Date(clock.now().getTime() + 31 * DAY)
    await expect(create.execute(input({ sendAt }))).rejects.toBeInstanceOf(InvalidAnnouncementError)
    await expect(create.execute(input())).resolves.toMatchObject({ dryRun: false })
  })
})

describe('SendAnnouncements', () => {
  it('sends each matching device its own language once, then forgets the announcement', async () => {
    await register('a')
    await register('b', { locale: 'pt-BR' })
    await register('c', { preferences: { announcements: false } })
    await register('d', { preferences: {} })
    const created = await create.execute(input())
    expect(created).toMatchObject({ devices: 2 })

    await expect(tick()).resolves.toMatchObject({ sent: 2, finished: true })
    expect(sender.sent.map((s) => s.message)).toEqual([
      expect.objectContaining({ title: 'News', body: 'Something new', kind: 'announcement' }),
      expect.objectContaining({ title: 'Novidades', body: 'Algo novo', kind: 'announcement' }),
    ])
    for (const { message } of sender.sent) {
      expect(message.data).toBeUndefined()
      expect(message.threadId).toBeUndefined()
    }
    expect(items('ANNOUNCEMENT')).toEqual([])
    await tick()
    expect(sender.sent).toHaveLength(2)
  })

  it('waits for sendAt, then goes out once even if the tick is run again', async () => {
    await register('a')
    await create.execute(input({ sendAt: new Date('2027-03-01T15:00:00Z') }))
    await tick()
    expect(sender.sent).toEqual([])

    clock.advance(3 * 60 * 60 * 1000)
    const [first, second] = await Promise.all([tick(), tick()])
    expect(first.sent + second.sent).toBe(1)
    await tick()
    expect(sender.sent).toHaveLength(1)
  })

  it('carries a large audience over several ticks with its cursor', async () => {
    const installs = Array.from({ length: 60 }, (_, i) => `i${String(i).padStart(2, '0')}`)
    for (const id of installs) await register(id)
    await create.execute(input())

    const first = await tick(new StepBudget(20))
    expect(first).toMatchObject({ finished: false })
    expect(sender.sent.length).toBeGreaterThan(0)
    expect(sender.sent.length).toBeLessThan(60)
    expect(items('ANNOUNCEMENT')).toHaveLength(1)

    let ticks = 1
    while (items('ANNOUNCEMENT').length > 0 && ticks < 20) {
      await tick(new StepBudget(20))
      ticks += 1
    }
    expect(ticks).toBeGreaterThan(2)
    expect(tokens()).toEqual(installs.map((id) => `token${id}`).sort())
  })

  it('skips a device that turned announcements off after the announcement was made', async () => {
    await register('a')
    await create.execute(input())
    await register('a', { preferences: { announcements: false } })
    await expect(tick()).resolves.toMatchObject({ sent: 0 })
    expect(sender.sent).toEqual([])
  })

  it('removes a dead token', async () => {
    await register('a')
    await create.execute(input())
    sender.next = [{ kind: 'token_invalid', reason: 'Unregistered' }]
    await expect(tick()).resolves.toMatchObject({ skipped: 1 })
    await expect(devices.getPushTarget('user-a', 'a')).resolves.toBeNull()
    expect(items('AUDIENCE#ANNOUNCEMENTS')).toEqual([])
  })

  it('tries a retryable failure again on the next tick, without resending to the others', async () => {
    await register('a')
    await register('b')
    await register('c')
    await create.execute(input())
    sender.next = [{ kind: 'delivered' }, { kind: 'failed', status: 503, reason: 'ServiceUnavailable' }]
    await expect(tick()).resolves.toMatchObject({ sent: 1, failed: 1, finished: true })
    expect(sender.sent).toHaveLength(2)

    await expect(tick()).resolves.toMatchObject({ sent: 2 })
    expect(tokens()).toEqual(['tokena', 'tokenb', 'tokenb', 'tokenc'])
    expect(items('ANNOUNCEMENT')).toEqual([])
  })

  it('gives up on a device that fails on three ticks in a row, counts it as an error and goes on', async () => {
    await register('a')
    await register('b')
    await register('c')
    await create.execute(input())
    const send = sender.send.bind(sender)
    sender.send = async (target, message) => {
      const result = await send(target, message)
      return target.token === 'tokenb' ? { kind: 'failed', status: 403, reason: 'BadEnvironmentKeyInToken' } : result
    }
    await expect(tick()).resolves.toMatchObject({ sent: 1, failed: 1, errors: 0 })
    await expect(tick()).resolves.toMatchObject({ sent: 0, failed: 1, errors: 0 })
    await expect(tick()).resolves.toMatchObject({ sent: 1, failed: 1, errors: 1 })
    expect(tokens()).toEqual(['tokena', 'tokenb', 'tokenb', 'tokenb', 'tokenc'])
    expect(items('ANNOUNCEMENT')).toEqual([])
  })

  it('gives up on a device APNs refuses for good and goes on', async () => {
    await register('a')
    await register('b')
    await create.execute(input())
    sender.next = [{ kind: 'failed', status: 400, reason: 'PayloadTooLarge' }]
    await expect(tick()).resolves.toMatchObject({ sent: 1, failed: 1 })
    expect(items('ANNOUNCEMENT')).toEqual([])
  })

  it('drops an announcement nobody could be sent within 7 days of its send time', async () => {
    await register('a')
    await create.execute(input())
    clock.advance(7 * DAY)
    await tick()
    expect(sender.sent).toEqual([])
  })

  it('never reads the table with a Scan', async () => {
    await register('a')
    await create.execute(input())
    await tick()
    expect(db.sent.map((c) => c.name)).not.toContain('ScanCommand')
  })
})

describe('the announcement audience', () => {
  it('holds an item only while announcements is true, with the device expiry', async () => {
    await register('a')
    const [item] = items('AUDIENCE#ANNOUNCEMENTS')
    expect(item).toMatchObject({
      sk: 'a',
      userId: 'user-a',
      platform: 'ios',
      appVersion: '1.2.0',
      locale: 'en-GB',
      expiresAt: db.get({ pk: 'USER#user-a', sk: 'DEVICE#a' })!.expiresAt,
    })
    await register('a', { preferences: { announcements: false } })
    expect(items('AUDIENCE#ANNOUNCEMENTS')).toEqual([])
  })

  it('goes with the device, with an install that moves accounts, and with the 20-device trim', async () => {
    await register('a')
    await devices.remove('user-a', 'a')
    expect(items('AUDIENCE#ANNOUNCEMENTS')).toEqual([])

    await register('b', {}, 'one')
    await register('b', { preferences: {} }, 'two')
    expect(items('AUDIENCE#ANNOUNCEMENTS')).toEqual([])

    for (let i = 0; i < 21; i++) {
      await register(
        `t${String(i).padStart(2, '0')}`,
        { lastActiveAt: `2027-02-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` },
        'many',
      )
    }
    expect(items('AUDIENCE#ANNOUNCEMENTS')).toHaveLength(20)
    expect(items('AUDIENCE#ANNOUNCEMENTS').map((i) => i.sk)).not.toContain('t00')
  })

  it('goes with the account', async () => {
    await register('a', {}, 'me')
    await register('b', {}, 'me')
    await register('c', {}, 'someone-else')
    db.items.set('USER#me\u0000PROFILE', { pk: 'USER#me', sk: 'PROFILE', userId: 'me' })
    await new DynamoUserRepository(
      db.client,
      TABLE,
      async () => {},
      () => clock.now().getTime(),
    ).remove('me')
    expect(items('AUDIENCE#ANNOUNCEMENTS').map((i) => i.sk)).toEqual(['c'])
  })

  it('goes with the account even when the device is registered while the deletion runs', async () => {
    db.items.set('USER#me\u0000PROFILE', { pk: 'USER#me', sk: 'PROFILE', userId: 'me' })
    const send = db.send.bind(db)
    let raced = false
    db.send = async (command) => {
      const out = await send(command)
      const input = command.input as { ProjectionExpression?: string }
      if (!raced && input.ProjectionExpression?.startsWith('pk, sk, issuer')) {
        raced = true
        await register('late', {}, 'me')
      }
      return out
    }
    await new DynamoUserRepository(
      db.client,
      TABLE,
      async () => {},
      () => clock.now().getTime(),
    ).remove('me')
    expect(db.all().filter((i) => i.pk !== 'RESCHEDULE')).toEqual([])
  })

  it('is not listed once the device has expired, even before TTL deletes it', async () => {
    await register('a')
    clock.advance(91 * DAY)
    await expect(create.execute(input({ dryRun: true }))).resolves.toEqual({ dryRun: true, devices: 0 })
  })
})

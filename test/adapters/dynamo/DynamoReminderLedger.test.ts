import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoDeviceRepository } from '../../../src/adapters/dynamo/DynamoDeviceRepository.js'
import {
  DynamoReminderLedger,
  meteredDynamo,
  type ConsumedUnits,
} from '../../../src/adapters/dynamo/DynamoReminderLedger.js'
import { DynamoTripRepository } from '../../../src/adapters/dynamo/DynamoTripRepository.js'
import { sha256ReminderIds } from '../../../src/adapters/system/sha256ReminderIds.js'
import { RescheduleMarkedUsers } from '../../../src/application/push/RescheduleMarkedUsers.js'
import { RunPushTick } from '../../../src/application/push/RunPushTick.js'
import { SendDueReminders } from '../../../src/application/push/SendDueReminders.js'
import type { PushSender } from '../../../src/application/ports/PushSender.js'
import type { PushMessage, PushTarget } from '../../../src/domain/devices/Push.js'
import { FakeDynamo } from '../../helpers/fakeDynamo.js'
import { StepBudget } from '../../helpers/fakeReminderLedger.js'
import { FixedClock } from '../../helpers/fakePorts.js'

const TABLE = 'imontour-test'
const USER = 'user-1'

const row = (id: string, dueAt: string) => ({
  reminderId: id,
  installId: 'install-1',
  tripId: 'trip-1',
  destinationId: 'd-1',
  kind: 'tripStart' as const,
  localDate: dueAt.slice(0, 10),
  dueAt: new Date(dueAt),
  locArgs: ['3', 'London'],
})

let fake: FakeDynamo
let clock: FixedClock
let consumed: ConsumedUnits[]
let ledger: DynamoReminderLedger

beforeEach(() => {
  fake = new FakeDynamo()
  // A live account: add() only writes while the user's profile exists.
  fake.items.set(`USER#${USER}\u0000PROFILE`, { pk: `USER#${USER}`, sk: 'PROFILE' })
  clock = new FixedClock(new Date('2027-03-01T12:00:00Z'))
  consumed = []
  ledger = new DynamoReminderLedger(
    meteredDynamo(fake.client, (u) => consumed.push(u)),
    TABLE,
    { clock },
  )
})

const pointers = () => fake.all().filter((i) => i.pk.startsWith('DUE#'))
const stored = (id: string) => fake.get({ pk: `USER#${USER}`, sk: `REMINDER#${id}` })

describe('DynamoReminderLedger', () => {
  it('adds a row with its due pointer and TTLs, and never adds the same id twice in any state', async () => {
    await ledger.add(USER, row('r1', '2027-03-29T08:00:00.000Z'))
    expect(stored('r1')).toMatchObject({
      state: 'pending',
      dueAt: '2027-03-29T08:00:00.000Z',
      expiresAt: Date.parse('2027-04-28T08:00:00.000Z') / 1000,
    })
    expect(pointers()).toEqual([
      {
        pk: 'DUE#2027-03-29T08',
        sk: `2027-03-29T08:00:00.000Z#${USER}#r1`,
        userId: USER,
        reminderId: 'r1',
        dueAt: '2027-03-29T08:00:00.000Z',
        expiresAt: Date.parse('2027-03-30T08:00:00.000Z') / 1000,
      },
    ])

    const p = { userId: USER, reminderId: 'r1', dueAt: new Date('2027-03-29T08:00:00.000Z') }
    await ledger.claim(p, clock.now(), new Date('2027-03-01T12:05:00Z'))
    await ledger.finish(p, 'sent')
    await ledger.add(USER, row('r1', '2027-03-29T08:00:00.000Z'))
    expect(stored('r1')!.state).toBe('sent')
    expect(pointers()).toEqual([])
  })

  it('adds nothing for an account that was deleted', async () => {
    fake.items.delete(`USER#${USER}\u0000PROFILE`)
    await ledger.add(USER, row('r1', '2027-03-29T08:00:00.000Z'))
    expect(fake.all()).toEqual([])
  })

  it('moves and drops only pending rows, with their pointers', async () => {
    await ledger.add(USER, row('r1', '2027-03-29T08:00:00.000Z'))
    const from = new Date('2027-03-29T08:00:00.000Z')
    const to = new Date('2027-03-29T03:30:00.000Z')
    expect(await ledger.move(USER, 'r1', from, to)).toBe(true)
    expect(stored('r1')!.dueAt).toBe(to.toISOString())
    expect(pointers().map((p) => p.pk)).toEqual(['DUE#2027-03-29T03'])

    await ledger.claim({ userId: USER, reminderId: 'r1', dueAt: to }, clock.now(), new Date('2027-03-01T12:05:00Z'))
    expect(await ledger.move(USER, 'r1', to, from)).toBe(false)
    expect(await ledger.drop(USER, 'r1', to)).toBe(false)
    expect(stored('r1')).toBeDefined()

    await ledger.add(USER, row('r2', '2027-04-04T17:00:00.000Z'))
    expect(await ledger.drop(USER, 'r2', new Date('2027-04-04T17:00:00.000Z'))).toBe(true)
    expect(stored('r2')).toBeUndefined()
    expect(pointers().map((p) => p.reminderId)).toEqual(['r1'])
  })

  it('throws, rather than treating it as a lost condition, when a transaction is cancelled by a throttle', async () => {
    await ledger.add(USER, row('r1', '2027-03-29T08:00:00.000Z'))
    const send = fake.client.send.bind(fake.client)
    fake.client.send = (async (command: { input: { TransactItems?: unknown[] } }) => {
      if (command.input.TransactItems) {
        throw Object.assign(new Error('cancelled'), {
          name: 'TransactionCanceledException',
          CancellationReasons: command.input.TransactItems.map(() => ({ Code: 'ThrottlingError' })),
        })
      }
      return send(command as never)
    }) as typeof fake.client.send
    const from = new Date('2027-03-29T08:00:00.000Z')
    await expect(ledger.add(USER, row('r2', '2027-03-30T08:00:00.000Z'))).rejects.toThrow('cancelled')
    await expect(ledger.move(USER, 'r1', from, new Date('2027-03-29T09:00:00.000Z'))).rejects.toThrow('cancelled')
    await expect(ledger.drop(USER, 'r1', from)).rejects.toThrow('cancelled')
  })

  it('does not claim through a stale pointer left by a move', async () => {
    await ledger.add(USER, row('r1', '2027-03-29T08:00:00.000Z'))
    const old = new Date('2027-03-29T08:00:00.000Z')
    await ledger.move(USER, 'r1', old, new Date('2027-03-29T12:00:00.000Z'))
    const lease = new Date('2027-03-01T12:05:00Z')
    expect(await ledger.claim({ userId: USER, reminderId: 'r1', dueAt: old }, clock.now(), lease)).toEqual({
      kind: 'missing',
    })
    expect(stored('r1')!.state).toBe('pending')
  })

  it('leaves a row alone when a late release or finish arrives after another tick took it over', async () => {
    const dueAt = new Date('2027-03-29T08:00:00.000Z')
    const p = { userId: USER, reminderId: 'r1', dueAt }
    await ledger.add(USER, row('r1', dueAt.toISOString()))
    await ledger.claim(p, clock.now(), new Date('2027-03-01T12:05:00Z'))
    await ledger.finish(p, 'sent')
    await ledger.release(p)
    expect(stored('r1')!.state).toBe('sent')
    await ledger.add(USER, row('r2', dueAt.toISOString()))
    await ledger.finish({ ...p, reminderId: 'r2' }, 'skipped')
    expect(stored('r2')!.state).toBe('pending')
    expect(pointers().map((x) => x.reminderId)).toEqual(['r2'])
  })

  it('keeps a mark renewed after it was read', async () => {
    await ledger.mark([USER, USER])
    const [first] = await ledger.marked(10)
    clock.advance(1)
    await ledger.mark([USER])
    await ledger.clearMark(first!)
    const [renewed] = await ledger.marked(10)
    expect(renewed!.markedAt > first!.markedAt).toBe(true)
    await ledger.clearMark(renewed!)
    expect(await ledger.marked(10)).toEqual([])
  })

  it('finds pointers due in a window across hour partitions, oldest first', async () => {
    await ledger.add(USER, row('late', '2027-03-29T09:59:00.000Z'))
    await ledger.add(USER, row('early', '2027-03-29T07:30:00.000Z'))
    await ledger.add(USER, row('edge', '2027-03-29T10:00:00.000Z'))
    await ledger.add(USER, row('out', '2027-03-29T10:00:00.001Z'))
    await ledger.add(USER, row('before', '2027-03-29T06:59:59.999Z'))
    const due = await ledger.due(new Date('2027-03-29T07:00:00Z'), new Date('2027-03-29T10:00:00Z'))
    expect(due.map((d) => d.reminderId)).toEqual(['early', 'late', 'edge'])
  })

  it('claims a pending row once, again after its lease, and reports missing and finished rows', async () => {
    const dueAt = new Date('2027-03-29T08:00:00.000Z')
    const p = { userId: USER, reminderId: 'r1', dueAt }
    expect(await ledger.claim(p, clock.now(), dueAt)).toEqual({ kind: 'missing' })

    await ledger.add(USER, row('r1', dueAt.toISOString()))
    const lease = new Date('2027-03-01T12:05:00Z')
    expect(await ledger.claim(p, clock.now(), lease)).toMatchObject({ kind: 'claimed', row: { reminderId: 'r1' } })
    expect(await ledger.claim(p, new Date('2027-03-01T12:04:59Z'), lease)).toEqual({ kind: 'taken' })
    expect(await ledger.claim(p, new Date('2027-03-01T12:05:01Z'), new Date('2027-03-01T12:10:01Z'))).toMatchObject({
      kind: 'claimed',
    })

    await ledger.release(p)
    expect(stored('r1')).toMatchObject({ state: 'pending' })
    expect(stored('r1')).not.toHaveProperty('leaseUntil')

    await ledger.claim(p, clock.now(), lease)
    await ledger.finish(p, 'skipped')
    expect(await ledger.claim(p, clock.now(), lease)).toEqual({ kind: 'finished' })
  })

  it('does not recreate a row deleted while it was being sent', async () => {
    const dueAt = new Date('2027-03-29T08:00:00.000Z')
    const p = { userId: USER, reminderId: 'r1', dueAt }
    await ledger.add(USER, row('r1', dueAt.toISOString()))
    await ledger.claim(p, clock.now(), new Date('2027-03-01T12:05:00Z'))
    fake.items.delete(`USER#${USER}\u0000REMINDER#r1`)
    await ledger.finish(p, 'sent')
    await ledger.release(p)
    expect(stored('r1')).toBeUndefined()
    expect(pointers()).toEqual([])
  })

  it('reads a user’s trips, devices and rows in one pass, and reports the capacity used', async () => {
    await ledger.add(USER, row('r1', '2027-03-29T08:00:00.000Z'))
    consumed.length = 0
    const sources = await ledger.loadUser(USER)
    expect(sources.rows.map((r) => r.reminderId)).toEqual(['r1'])
    expect(sources.trips).toEqual([])
    expect(consumed.length).toBe(1)
    expect(consumed[0]!.read).toBeGreaterThan(0)
  })
})

describe('DynamoReminderLedger and device retention', () => {
  it('plans for no device past its expiresAt (decision 8)', async () => {
    const device = (installId: string, expiresAt: number) => ({
      pk: `USER#${USER}`,
      sk: `DEVICE#${installId}`,
      installId,
      timeZone: 'Europe/London',
      apnsToken: 'a1b2',
      preferences: { tripReminders: true },
      expiresAt,
    })
    const now = Math.floor(clock.now().getTime() / 1000)
    fake.items.set(`USER#${USER}\u0000DEVICE#gone`, device('gone', now))
    fake.items.set(`USER#${USER}\u0000DEVICE#live`, device('live', now + 1))
    const { devices } = await ledger.loadUser(USER)
    expect(devices.map((d) => d.installId)).toEqual(['live'])
  })
})

describe('the push tick over the DynamoDB adapters', () => {
  it('schedules from a trip and device written through their repositories, then sends once', async () => {
    const devices = new DynamoDeviceRepository(fake.client, TABLE, clock)
    const trips = new DynamoTripRepository(fake.client, TABLE)
    await devices.upsert(USER, 'install-1', {
      apnsToken: 'a1b2c3d4',
      bundleId: 'com.example.imontour',
      apnsEnvironment: 'production',
      platform: 'ios',
      appVersion: '1.0.0',
      locale: 'en-GB',
      timeZone: 'Asia/Kolkata',
      lastActiveAt: '2027-03-01T08:00:00.000Z',
      preferences: { tripReminders: true, tripStartLeadDays: 1 },
    })
    await trips.create(USER, {
      schemaVersion: 1,
      id: 'trip-1',
      name: 'Spring',
      revision: 1,
      updatedAt: '2027-03-01T10:00:00.000Z',
      destinations: [
        {
          id: 'd-1',
          rawInput: ' London ',
          color: 'blue',
          place: { displayName: 'London, UK', type: 'city', latitude: 0, longitude: 0 },
          timing: { mode: 'dates', startDay: '2027-04-01', endDay: '2027-04-03', isPlaceholder: false },
        },
      ],
    })
    await ledger.mark([USER])

    const sent: { target: PushTarget; message: PushMessage }[] = []
    const sender: PushSender = {
      send: async (target, message) => {
        sent.push({ target, message })
        return { kind: 'delivered' }
      },
    }
    const tick = () =>
      new RunPushTick(
        new RescheduleMarkedUsers(ledger, sha256ReminderIds, clock, new StepBudget()),
        new SendDueReminders(ledger, devices, trips, sender, clock, new StepBudget()),
        null,
      ).execute()

    await tick()
    clock.current = new Date('2027-03-31T03:45:00Z') // 09:15 in Kolkata, the day before
    await tick()
    await tick()

    expect(sent).toHaveLength(1)
    expect(sent[0]!.message).toMatchObject({
      locArgs: ['1', 'London'],
      expiresAt: new Date('2027-03-31T06:30:00.000Z'),
    })
    expect(sent[0]!.message.collapseId).toMatch(/^[A-Za-z0-9_-]{32}$/)
  })
})

import { beforeEach, describe, expect, it } from 'vitest'
import { RescheduleMarkedUsers } from '../../../src/application/push/RescheduleMarkedUsers.js'
import { RunPushTick } from '../../../src/application/push/RunPushTick.js'
import { SendDueReminders } from '../../../src/application/push/SendDueReminders.js'
import type { PushSender } from '../../../src/application/ports/PushSender.js'
import type { DeviceInput } from '../../../src/domain/devices/Device.js'
import type { PushMessage, PushResult, PushTarget } from '../../../src/domain/devices/Push.js'
import { reminderSettings } from '../../../src/domain/push/Reminder.js'
import type { Destination, Trip } from '../../../src/domain/trips/Trip.js'
import { MemoryReminderLedger, StepBudget, plainReminderIds } from '../../helpers/fakeReminderLedger.js'
import { FixedClock, MemoryTripRepository } from '../../helpers/fakePorts.js'
import { MemoryDeviceRepository } from '../../helpers/memoryHandlers.js'

const USER = 'user-1'
const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

class FakeSender implements PushSender {
  readonly sent: { target: PushTarget; message: PushMessage }[] = []
  next: PushResult[] = []
  async send(target: PushTarget, message: PushMessage): Promise<PushResult> {
    this.sent.push({ target, message })
    return this.next.shift() ?? { kind: 'delivered' }
  }
}

const destination = (id: string, name: string, startDay: string): Destination => ({
  id,
  rawInput: name,
  color: 'blue',
  place: { displayName: name, type: 'city', latitude: 0, longitude: 0 },
  timing: { mode: 'dates', startDay, endDay: startDay, isPlaceholder: false },
})

const deviceInput = (over: Partial<DeviceInput> = {}): DeviceInput => ({
  apnsToken: 'a1b2c3d4',
  bundleId: 'com.example.imontour',
  apnsEnvironment: 'production',
  platform: 'ios',
  appVersion: '1.0.0',
  locale: 'en-GB',
  timeZone: 'Europe/London',
  lastActiveAt: '2027-03-01T08:00:00.000Z',
  preferences: { tripReminders: true, tripStartLeadDays: 3 },
  ...over,
})

let clock: FixedClock
let ledger: MemoryReminderLedger
let devices: MemoryDeviceRepository
let trips: MemoryTripRepository
let sender: FakeSender

beforeEach(() => {
  clock = new FixedClock(new Date('2027-03-01T12:00:00Z'))
  ledger = new MemoryReminderLedger()
  devices = new MemoryDeviceRepository()
  trips = new MemoryTripRepository()
  sender = new FakeSender()
})

/** Keeps what the reschedule reads (the ledger's sources) in step with the repositories the send step reads. */
async function syncSources(userId = USER) {
  const all = [...devices.byInstall.values()].filter((d) => d.userId === userId)
  const userTrips = [...trips.trips.entries()].filter(([k]) => k.startsWith(`${userId}/`)).map(([, t]) => t)
  ledger.sources.set(userId, {
    devices: all.map((d) => ({
      installId: d.installId,
      timeZone: d.timeZone,
      hasToken: d.apnsToken !== '',
      ...reminderSettings(d.preferences),
    })),
    trips: userTrips.map((t) => ({
      id: t.id,
      destinations: t.destinations.map((d) => ({
        id: d.id,
        name: d.rawInput,
        startDay: d.timing.startDay ?? null,
        isPlaceholder: d.timing.isPlaceholder,
      })),
    })),
  })
  await ledger.mark([userId])
}

async function putDevice(installId: string, over: Partial<DeviceInput> = {}, userId = USER) {
  await devices.upsert(userId, installId, deviceInput(over))
  await syncSources(userId)
}

async function putTrip(trip: Partial<Trip> & { id: string }, userId = USER) {
  const full: Trip = {
    schemaVersion: 1,
    name: 'Spring',
    revision: 1,
    updatedAt: '2027-03-01T10:00:00.000Z',
    destinations: [destination('d-1', 'London', '2027-04-01'), destination('d-2', 'Paris', '2027-04-05')],
    ...trip,
  }
  trips.trips.set(`${userId}/${trip.id}`, full)
  await syncSources(userId)
}

function tick(budget = new StepBudget()) {
  return new RunPushTick(
    new RescheduleMarkedUsers(ledger, plainReminderIds, clock, budget),
    new SendDueReminders(ledger, devices, trips, sender, clock, budget),
    null,
  ).execute()
}

const rows = (userId = USER) => [...ledger.userRows(userId).values()]
const at = (iso: string) => (clock.current = new Date(iso))

describe('the push tick', () => {
  it('schedules a marked user, clears the mark, and sends each reminder once when due', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })

    const first = await tick()
    expect(first.reschedule).toMatchObject({ users: 1, added: 2, finished: true })
    expect(ledger.marks.size).toBe(0)
    expect(rows().map((r) => [r.kind, r.dueAt.toISOString(), r.state])).toEqual([
      ['tripStart', '2027-03-29T08:00:00.000Z', 'pending'],
      ['leavingSoon', '2027-04-04T17:00:00.000Z', 'pending'],
    ])
    expect(sender.sent).toEqual([])

    at('2027-03-29T08:05:00Z')
    expect((await tick()).send).toMatchObject({ sent: 1 })
    expect(sender.sent[0]!.message).toMatchObject({
      titleLocKey: 'PUSH_TRIP_START_TITLE',
      locKey: 'PUSH_TRIP_START_BODY',
      locArgs: ['3', 'London'],
      kind: 'tripStart',
      threadId: 'trip-1',
      data: { tripId: 'trip-1', destinationId: 'd-1' },
      collapseId: 'install-1|trip-1|d-1|tripStart|2027-03-29',
      expiresAt: new Date('2027-03-29T11:00:00.000Z'),
    })

    clock.advance(15 * MINUTE)
    await tick()
    expect(sender.sent).toHaveLength(1)
    expect(rows()[0]!.state).toBe('sent')
  })

  it('skips a reminder more than 3 hours late', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await tick()
    at('2027-03-29T11:01:00Z')
    await tick()
    expect(sender.sent).toEqual([])
  })

  it('skips only the device whose local schedule for the trip is fresh', async () => {
    await putTrip({ id: 'trip-1', revision: 4 })
    await putDevice('fresh', {
      preferences: {
        tripReminders: true,
        tripStartLeadDays: 3,
        localReminderTripId: 'trip-1',
        localReminderTripRevision: 4,
      },
    })
    await putDevice('stale', {
      apnsToken: 'ffff',
      preferences: {
        tripReminders: true,
        tripStartLeadDays: 3,
        localReminderTripId: 'trip-1',
        localReminderTripRevision: 3,
      },
    })
    await tick()
    at('2027-03-29T08:05:00Z')
    const { send } = await tick()
    expect(send).toMatchObject({ sent: 1, skipped: 1 })
    expect(sender.sent.map((s) => s.target.token)).toEqual(['ffff'])
  })

  it('resends with the same collapse id when a claim was never finished and its lease ran out', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await tick()
    at('2027-03-29T08:00:00Z')
    const [pointer] = await ledger.due(new Date(0), clock.now())
    // A tick claimed it and died before sending or marking it.
    await ledger.claim(pointer!, clock.now(), new Date(clock.now().getTime() + 5 * MINUTE))

    clock.advance(2 * MINUTE)
    await tick()
    expect(sender.sent).toEqual([])

    clock.advance(4 * MINUTE)
    await tick()
    expect(sender.sent.map((s) => s.message.collapseId)).toEqual(['install-1|trip-1|d-1|tripStart|2027-03-29'])
  })

  it('moves a pending reminder to a new time zone, keeping its id, and leaves a sent one alone', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await tick()
    at('2027-03-29T08:05:00Z')
    await tick()

    await putDevice('install-1', { timeZone: 'Asia/Kolkata' })
    const { reschedule } = await tick()
    expect(reschedule).toMatchObject({ moved: 1, added: 0, dropped: 0 })
    expect(rows().map((r) => [r.reminderId.split('|')[3], r.dueAt.toISOString(), r.state])).toEqual([
      ['tripStart', '2027-03-29T08:00:00.000Z', 'sent'],
      ['leavingSoon', '2027-04-04T12:30:00.000Z', 'pending'],
    ])
    expect([...ledger.pointers.values()].map((d) => d.toISOString())).toEqual(['2027-04-04T12:30:00.000Z'])
  })

  it('never moves a reminder another tick has claimed', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await tick()
    const pointer = (await ledger.due(new Date(0), new Date('2030-01-01')))[0]!
    await ledger.claim(pointer, clock.now(), new Date(clock.now().getTime() + 5 * MINUTE))
    await putDevice('install-1', { timeZone: 'Asia/Kolkata' })
    await tick()
    expect(rows()[0]).toMatchObject({ state: 'sending', dueAt: new Date('2027-03-29T08:00:00.000Z') })
  })

  it('replaces the pending reminder when the trip dates change', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await tick()
    await putTrip({ id: 'trip-1', destinations: [destination('d-1', 'London', '2027-04-10')] })
    const { reschedule } = await tick()
    expect(reschedule).toMatchObject({ added: 1, dropped: 2 })
    expect(rows().map((r) => r.reminderId)).toEqual(['install-1|trip-1|d-1|tripStart|2027-04-07'])
    expect(ledger.pointers.size).toBe(1)
  })

  it('drops pending reminders when the trip is deleted or the install moves to another account', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await putTrip({ id: 'trip-2', destinations: [destination('d-9', 'Rome', '2027-05-01')] })
    await tick()
    expect(rows()).toHaveLength(3)

    trips.trips.delete(`${USER}/trip-1`)
    await syncSources()
    await tick()
    expect(rows().map((r) => r.tripId)).toEqual(['trip-2'])

    await putDevice('install-1', {}, 'user-2')
    await syncSources(USER)
    await tick()
    expect(rows()).toEqual([])
  })

  it('removes a pointer whose ledger row is gone (account deleted) and sends nothing', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await tick()
    ledger.deleteUser(USER)
    at('2027-03-29T08:05:00Z')
    expect((await tick()).send).toMatchObject({ stale: 1, sent: 0 })
    expect(await ledger.due(new Date(0), new Date('2030-01-01'))).toHaveLength(1)
  })

  it('keeps a mark set again while the user was being rescheduled', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    // A trip lands (and marks the user) after the reschedule read the partition: the first pass misses it,
    // its mark survives the clear, and the user is rescheduled again with the trip.
    ledger.duringLoad = () => {
      ledger.duringLoad = undefined
      trips.trips.set(`${USER}/trip-2`, { ...trips.trips.get(`${USER}/trip-1`)!, id: 'trip-2' })
      void syncSources()
    }
    const { reschedule } = await tick()
    expect(reschedule.users).toBe(2)
    expect(new Set(rows().map((r) => r.tripId))).toEqual(new Set(['trip-1', 'trip-2']))
    expect(ledger.marks.has(USER)).toBe(false)
  })

  it('stops when the budget runs out and the next tick carries on', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    const { reschedule } = await tick(new StepBudget(3))
    expect(reschedule).toMatchObject({ added: 1, finished: false })
    expect(ledger.marks.has(USER)).toBe(true)

    const next = await tick()
    expect(next.reschedule).toMatchObject({ added: 1, finished: true })
    expect(rows()).toHaveLength(2)
  })

  it('removes a dead token and skips; a failed send waits for the next tick', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await tick()
    at('2027-03-29T08:05:00Z')
    sender.next = [{ kind: 'failed', status: 503, reason: 'ServiceUnavailable' }]
    expect((await tick()).send).toMatchObject({ failed: 1 })
    expect(rows()[0]!.state).toBe('pending')

    clock.advance(15 * MINUTE)
    sender.next = [{ kind: 'token_invalid', reason: 'Unregistered' }]
    expect((await tick()).send).toMatchObject({ skipped: 1 })
    expect(rows()[0]!.state).toBe('skipped')
    expect(devices.byInstall.has('install-1')).toBe(false)
    expect(sender.sent).toHaveLength(2)
  })

  it('still sends a reminder that falls due just as its user is rescheduled', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await tick()
    at('2027-03-29T08:00:05Z')
    await putDevice('install-1') // the app opened at 08:55 local: a device upsert marks the user
    const { reschedule, send } = await tick()
    expect(reschedule).toMatchObject({ dropped: 0 })
    expect(send).toMatchObject({ sent: 1 })
  })

  it('sends a reminder due a little before the trip was added, within the send window', async () => {
    await putDevice('install-1')
    at('2027-03-29T08:30:00Z')
    await putTrip({ id: 'trip-1' })
    expect((await tick()).send).toMatchObject({ sent: 1 })
    expect(sender.sent[0]!.message).toMatchObject({ locArgs: ['3', 'London'] })
  })

  it('reschedules the other users when one fails, keeps its mark, and reports the error', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await putDevice('install-2', {}, 'user-0')
    const load = ledger.loadUser.bind(ledger)
    ledger.loadUser = async (userId) => {
      if (userId === 'user-0') throw new Error('bad item')
      return load(userId)
    }
    const { reschedule } = await tick()
    expect(reschedule).toMatchObject({ users: 1, added: 2, errors: 1 })
    expect(ledger.marks.has('user-0')).toBe(true)
    expect(ledger.marks.has(USER)).toBe(false)
  })

  it('sends the other reminders when one throws, and releases the one that failed', async () => {
    await putDevice('install-1')
    await putDevice('install-2')
    await putTrip({ id: 'trip-1' })
    await tick()
    at('2027-03-29T08:05:00Z')
    const send = sender.send.bind(sender)
    let calls = 0
    sender.send = async (target, message) => {
      if (++calls === 1) throw new Error('socket hang up')
      return send(target, message)
    }
    expect((await tick()).send).toMatchObject({ sent: 1, errors: 1 })
    expect(
      rows()
        .filter((r) => r.kind === 'tripStart')
        .map((r) => r.state)
        .sort(),
    ).toEqual(['pending', 'sent'])
  })

  it('goes on with the other reminders when a claim throws', async () => {
    await putDevice('install-1')
    await putDevice('install-2')
    await putTrip({ id: 'trip-1' })
    await tick()
    at('2027-03-29T08:05:00Z')
    const claim = ledger.claim.bind(ledger)
    let calls = 0
    ledger.claim = async (...args) => {
      if (++calls === 1) throw new Error('throttled')
      return claim(...args)
    }
    expect((await tick()).send).toMatchObject({ sent: 1, errors: 1, finished: true })
  })

  it('skips when the device turned reminders off or the trip is gone, at send time', async () => {
    await putDevice('install-1')
    await putTrip({ id: 'trip-1' })
    await tick()
    await devices.upsert(USER, 'install-1', deviceInput({ preferences: { tripReminders: false } }))
    trips.trips.delete(`${USER}/trip-1`)
    at('2027-03-29T08:05:00Z')
    expect((await tick()).send).toMatchObject({ skipped: 1, sent: 0 })
    void HOUR
  })
})

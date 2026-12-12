import { describe, expect, it } from 'vitest'
import {
  isFreshLocalSchedule,
  localTimeToUtc,
  planReminders,
  reminderSettings,
  type ReminderDevice,
  type ReminderTrip,
} from '../../../src/domain/push/Reminder.js'

const iso = (d: Date) => d.toISOString()

describe('localTimeToUtc', () => {
  it('turns a wall-clock time in a zone into the instant', () => {
    expect(iso(localTimeToUtc('2027-03-10', 9, 0, 'Europe/London'))).toBe('2027-03-10T09:00:00.000Z')
    expect(iso(localTimeToUtc('2027-07-10', 9, 0, 'Europe/London'))).toBe('2027-07-10T08:00:00.000Z')
    expect(iso(localTimeToUtc('2027-07-10', 18, 0, 'America/New_York'))).toBe('2027-07-10T22:00:00.000Z')
  })

  it('handles half and three-quarter hour offsets', () => {
    expect(iso(localTimeToUtc('2027-03-10', 9, 0, 'Asia/Kolkata'))).toBe('2027-03-10T03:30:00.000Z')
    expect(iso(localTimeToUtc('2027-03-10', 9, 0, 'Asia/Kathmandu'))).toBe('2027-03-10T03:15:00.000Z')
  })

  it('crosses the date line backwards', () => {
    expect(iso(localTimeToUtc('2027-03-10', 9, 0, 'Pacific/Auckland'))).toBe('2027-03-09T20:00:00.000Z')
  })

  it('takes the time just after a DST gap', () => {
    // 2027-03-28 01:30 does not exist in London (01:00 GMT → 02:00 BST): 02:30 BST, as Temporal's default does.
    expect(iso(localTimeToUtc('2027-03-28', 1, 30, 'Europe/London'))).toBe('2027-03-28T01:30:00.000Z')
  })

  it('takes the earlier instant in a DST overlap', () => {
    // 2027-10-31 01:30 happens twice in London: first at BST (00:30Z), then at GMT (01:30Z).
    expect(iso(localTimeToUtc('2027-10-31', 1, 30, 'Europe/London'))).toBe('2027-10-31T00:30:00.000Z')
  })
})

describe('reminderSettings', () => {
  it('reads the app preferences, off unless set', () => {
    expect(reminderSettings({ tripReminders: true, tripStartLeadDays: 3 })).toEqual({
      tripReminders: true,
      tripStartLeadDays: 3,
    })
    expect(reminderSettings({})).toEqual({ tripReminders: false, tripStartLeadDays: 0 })
    expect(reminderSettings({ tripReminders: 'yes', tripStartLeadDays: 5 })).toEqual({
      tripReminders: false,
      tripStartLeadDays: 0,
    })
  })
})

const device = (over: Partial<ReminderDevice> = {}): ReminderDevice => ({
  installId: 'install-1',
  timeZone: 'Europe/London',
  hasToken: true,
  tripReminders: true,
  tripStartLeadDays: 3,
  ...over,
})

const dest = (id: string, name: string, startDay: string | null, isPlaceholder = false) => ({
  id,
  name,
  startDay,
  isPlaceholder,
})

const trip: ReminderTrip = {
  id: 'trip-1',
  destinations: [dest('d-2', 'Paris', '2027-04-05'), dest('d-1', 'London', '2027-04-01'), dest('d-3', 'Rome', null)],
}

const now = new Date('2027-03-01T12:00:00Z')

describe('planReminders', () => {
  it('plans trip start at 09:00 local, lead days before the first start day, and leaving soon at 18:00 the evening before each later destination', () => {
    const plan = planReminders([trip], [device()], now)
    expect(
      plan.map((r) => ({ kind: r.kind, dest: r.destinationId, date: r.localDate, due: iso(r.dueAt), args: r.locArgs })),
    ).toEqual([
      { kind: 'tripStart', dest: 'd-1', date: '2027-03-29', due: '2027-03-29T08:00:00.000Z', args: ['3', 'London'] },
      {
        kind: 'leavingSoon',
        dest: 'd-2',
        date: '2027-04-04',
        due: '2027-04-04T17:00:00.000Z',
        args: ['London', 'Paris'],
      },
    ])
    expect(plan[0]!.key).toBe('install-1|trip-1|d-1|tripStart|2027-03-29')
  })

  it('computes each device in its own zone, including +05:30 and +05:45', () => {
    const plan = planReminders(
      [trip],
      [device({ installId: 'in', timeZone: 'Asia/Kolkata' }), device({ installId: 'np', timeZone: 'Asia/Kathmandu' })],
      now,
    )
    const starts = plan.filter((r) => r.kind === 'tripStart').map((r) => [r.installId, iso(r.dueAt)])
    expect(starts).toEqual([
      ['in', '2027-03-29T03:30:00.000Z'],
      ['np', '2027-03-29T03:15:00.000Z'],
    ])
  })

  it('sends no trip start when the lead is 0', () => {
    const plan = planReminders([trip], [device({ tripStartLeadDays: 0 })], now)
    expect(plan.map((r) => r.kind)).toEqual(['leavingSoon'])
  })

  it('plans nothing for a device without a token or with reminders off', () => {
    expect(planReminders([trip], [device({ hasToken: false }), device({ tripReminders: false })], now)).toEqual([])
  })

  it('ignores placeholder and undated destinations, so a trip with no anchored destination gets nothing', () => {
    const placeholder: ReminderTrip = { id: 'trip-2', destinations: [dest('x', 'Oslo', '2027-05-01', true)] }
    expect(planReminders([placeholder], [device()], now)).toEqual([])
  })

  it('never plans a time already past', () => {
    const plan = planReminders([trip], [device()], new Date('2027-03-30T00:00:00Z'))
    expect(plan.map((r) => r.kind)).toEqual(['leavingSoon'])
  })
})

describe('isFreshLocalSchedule', () => {
  const t = { id: 'trip-1', revision: 4, updatedAt: '2027-03-01T10:00:00.000Z' }

  it('matches the trip and revision the device scheduled', () => {
    expect(isFreshLocalSchedule({ localReminderTripId: 'trip-1', localReminderTripRevision: 4 }, t)).toBe(true)
    expect(isFreshLocalSchedule({ localReminderTripId: 'trip-1', localReminderTripRevision: 3 }, t)).toBe(false)
    expect(isFreshLocalSchedule({ localReminderTripId: 'trip-9', localReminderTripRevision: 4 }, t)).toBe(false)
  })

  it('falls back to updatedAt not later than localRemindersSyncedAt when no revision was sent', () => {
    const at = (s: string) => ({ localReminderTripId: 'trip-1', localRemindersSyncedAt: s })
    expect(isFreshLocalSchedule(at('2027-03-01T10:00:00Z'), t)).toBe(true)
    expect(isFreshLocalSchedule(at('2027-03-01T09:59:59Z'), t)).toBe(false)
    expect(isFreshLocalSchedule(at('not a date'), t)).toBe(false)
    expect(isFreshLocalSchedule({ localReminderTripId: 'trip-1' }, t)).toBe(false)
  })
})

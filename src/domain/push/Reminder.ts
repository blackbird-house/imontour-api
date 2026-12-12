/**
 * Trip reminders: which ones a user's devices should get and when (docs/push/decisions.md, decision 2).
 * Pure: no I/O. Time zones go through the built-in `Intl` (IANA names), so no package is needed.
 */

/** The payload `kind`, as the app reads it. */
export type ReminderKind = 'tripStart' | 'leavingSoon'

/** A reminder may be sent up to this long after its due time; later it is skipped. Also its `apns-expiration`. */
export const SEND_WINDOW_MS = 3 * 60 * 60 * 1000
/** How long a claimed reminder stays with the tick that claimed it before another may take it. */
export const CLAIM_LEASE_MS = 5 * 60 * 1000
/** A ledger row is kept this long after its due time, then removed by TTL. */
export const LEDGER_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

const TRIP_START_LOCAL_HOUR = 9
const LEAVING_SOON_LOCAL_HOUR = 18

/**
 * Localization keys, provisional until the app team confirms them (decision 9). Arguments: trip start
 * `[leadDays, destinationName]`, leaving soon `[fromDestinationName, toDestinationName]`.
 */
export const REMINDER_LOC_KEYS: Record<ReminderKind, { titleLocKey: string; locKey: string }> = {
  tripStart: { titleLocKey: 'PUSH_TRIP_START_TITLE', locKey: 'PUSH_TRIP_START_BODY' },
  leavingSoon: { titleLocKey: 'PUSH_LEAVING_SOON_TITLE', locKey: 'PUSH_LEAVING_SOON_BODY' },
}

export type Preferences = Record<string, boolean | number | string | null>

export type ReminderSettings = { tripReminders: boolean; tripStartLeadDays: number }

/** What the reminder rules need of a device. */
export type ReminderDevice = ReminderSettings & {
  installId: string
  timeZone: string
  hasToken: boolean
}

/** What the reminder rules need of a destination: its id, the name the person gave it and its timing. */
export type ReminderDestination = { id: string; name: string; startDay: string | null; isPlaceholder: boolean }

export type ReminderTrip = { id: string; destinations: ReminderDestination[] }

export type PlannedReminder = {
  /** (installId, tripId, destinationId, kind, local date): the reminder's identity; its id is a hash of it. */
  key: string
  installId: string
  tripId: string
  destinationId: string
  kind: ReminderKind
  /** The local calendar day it is due on, in the device's zone. */
  localDate: string
  dueAt: Date
  locArgs: string[]
}

const LEAD_DAYS = new Set([0, 1, 3, 7])

/** The device's reminder preferences. A missing or malformed value means off. */
export function reminderSettings(preferences: Preferences): ReminderSettings {
  const lead = preferences.tripStartLeadDays
  return {
    tripReminders: preferences.tripReminders === true,
    tripStartLeadDays: typeof lead === 'number' && LEAD_DAYS.has(lead) ? lead : 0,
  }
}

/** The identity of a reminder; the same inputs always give the same key. */
export function reminderKey(r: Pick<PlannedReminder, 'installId' | 'tripId' | 'destinationId' | 'kind' | 'localDate'>) {
  return [r.installId, r.tripId, r.destinationId, r.kind, r.localDate].join('|')
}

/**
 * Every reminder the user's devices should still get for these trips: trip start at 09:00 local,
 * `tripStartLeadDays` before the first anchored destination's start day (none when 0), and leaving soon at
 * 18:00 local the evening before the start day of each anchored destination after the first. Only devices with
 * a token and `tripReminders` on; never a time at or before `after` (the tick passes now minus the send window,
 * so a reminder that is due but still sendable stays planned).
 */
export function planReminders(trips: ReminderTrip[], devices: ReminderDevice[], after: Date): PlannedReminder[] {
  const plan: PlannedReminder[] = []
  for (const device of devices) {
    if (!device.hasToken || !device.tripReminders) continue
    for (const trip of trips) {
      const anchored = trip.destinations
        .filter((d): d is ReminderDestination & { startDay: string } => d.startDay != null && !d.isPlaceholder)
        .sort((a, b) => a.startDay.localeCompare(b.startDay))
      const first = anchored[0]
      if (!first) continue

      const add = (
        kind: ReminderKind,
        destination: ReminderDestination,
        localDate: string,
        hour: number,
        args: string[],
      ) => {
        const dueAt = localTimeToUtc(localDate, hour, 0, device.timeZone)
        if (dueAt.getTime() <= after.getTime()) return
        const base = { installId: device.installId, tripId: trip.id, destinationId: destination.id, kind, localDate }
        plan.push({ ...base, key: reminderKey(base), dueAt, locArgs: args })
      }

      if (device.tripStartLeadDays > 0) {
        const day = addDays(first.startDay, -device.tripStartLeadDays)
        add('tripStart', first, day, TRIP_START_LOCAL_HOUR, [String(device.tripStartLeadDays), first.name])
      }
      for (let i = 1; i < anchored.length; i++) {
        const to = anchored[i]!
        add('leavingSoon', to, addDays(to.startDay, -1), LEAVING_SOON_LOCAL_HOUR, [anchored[i - 1]!.name, to.name])
      }
    }
  }
  return plan
}

/**
 * True when the device schedules this trip's reminders itself and its schedule is current (decision 4): the
 * device names this trip and reports the trip's current revision, or, when it reports no revision, the trip has
 * not changed since `localRemindersSyncedAt`.
 */
export function isFreshLocalSchedule(
  preferences: Preferences,
  trip: { id: string; revision: number; updatedAt: string },
): boolean {
  if (preferences.localReminderTripId !== trip.id) return false
  const revision = preferences.localReminderTripRevision
  if (typeof revision === 'number') return revision === trip.revision
  const syncedAt = preferences.localRemindersSyncedAt
  if (typeof syncedAt !== 'string') return false
  const synced = Date.parse(syncedAt)
  return !Number.isNaN(synced) && Date.parse(trip.updatedAt) <= synced
}

/** `YYYY-MM-DD` plus `days` (negative goes back). */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

const formatters = new Map<string, Intl.DateTimeFormat>()

/** The zone's offset from UTC at `instantMs`, in milliseconds. */
function offsetMs(instantMs: number, timeZone: string): number {
  let f = formatters.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    formatters.set(timeZone, f)
  }
  const p = Object.fromEntries(f.formatToParts(new Date(instantMs)).map((x) => [x.type, Number(x.value)]))
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!)
  return asUtc - Math.floor(instantMs / 1000) * 1000
}

/**
 * The instant of `hour:minute` on `day` in `timeZone`. In a DST overlap it takes the earlier instant, and a time
 * inside a DST gap moves forward by the gap (the time just after it), as `Temporal`'s default does.
 */
export function localTimeToUtc(day: string, hour: number, minute: number, timeZone: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number]
  const wall = Date.UTC(y, m - 1, d, hour, minute)
  const DAY = 24 * 60 * 60 * 1000
  const before = offsetMs(wall - DAY, timeZone)
  const after = offsetMs(wall + DAY, timeZone)
  const valid = [...new Set([before, after])].map((o) => wall - o).filter((t) => wall - offsetMs(t, timeZone) === t)
  if (valid.length > 0) return new Date(Math.min(...valid))
  // In a gap: read the wall time with the offset from before the change, which lands just after the gap.
  return new Date(wall - before)
}

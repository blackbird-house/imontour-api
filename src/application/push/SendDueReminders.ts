import {
  CLAIM_LEASE_MS,
  REMINDER_LOC_KEYS,
  SEND_WINDOW_MS,
  isFreshLocalSchedule,
  reminderSettings,
} from '../../domain/push/Reminder.js'
import type { DeviceRepository } from '../devices/DeviceRepository.js'
import type { Clock } from '../ports/Clock.js'
import type { PushSender } from '../ports/PushSender.js'
import type { TripRepository } from '../trips/TripRepository.js'
import type { DuePointer, LedgerRow, ReminderLedger, WorkBudget } from './ReminderLedger.js'

export type SendReport = {
  sent: number
  skipped: number
  failed: number
  stale: number
  /** Reminders whose handling threw; released for the next tick where possible. */
  errors: number
  finished: boolean
}

/**
 * Tick step 2: sends the reminders due in the last {@link SEND_WINDOW_MS}. Each is claimed first (so two ticks
 * never both send it), then checked against the current device and trip: it is skipped when the device is gone or
 * no longer this user's, has no token, has reminders off, when the trip is gone, when it is more than the window
 * late, or when the device schedules this trip itself and is up to date (decision 4). A dead token removes the
 * device; a failed send goes back to pending for the next tick. The collapse id is the reminder id, so a resend
 * after a crash replaces the first notification on the phone: delivery is at least once, collapsed, not strictly
 * once (a crash or timeout after APNs accepted it, before the row is finished, resends it after the lease).
 * A reminder whose handling throws is logged by id and released; the rest go on.
 */
export class SendDueReminders {
  constructor(
    private readonly ledger: ReminderLedger,
    private readonly devices: DeviceRepository,
    private readonly trips: TripRepository,
    private readonly sender: PushSender,
    private readonly clock: Clock,
    private readonly budget: WorkBudget,
  ) {}

  async execute(): Promise<SendReport> {
    const report: SendReport = { sent: 0, skipped: 0, failed: 0, stale: 0, errors: 0, finished: false }
    const now = this.clock.now()
    for (const pointer of await this.ledger.due(new Date(now.getTime() - SEND_WINDOW_MS), now)) {
      if (!(await this.budget.next())) return report
      let claimed = false
      try {
        const claim = await this.ledger.claim(pointer, now, new Date(now.getTime() + CLAIM_LEASE_MS))
        if (claim.kind === 'taken') continue
        if (claim.kind !== 'claimed') {
          await this.ledger.deletePointer(pointer)
          report.stale += 1
          continue
        }
        claimed = true
        report[await this.deliver(pointer, claim.row, now)] += 1
      } catch (err) {
        console.error(`reminder ${pointer.reminderId} failed: ${(err as Error).name}: ${(err as Error).message}`)
        report.errors += 1
        if (claimed) await this.ledger.release(pointer).catch(() => undefined)
      }
    }
    report.finished = true
    return report
  }

  private async deliver(pointer: DuePointer, row: LedgerRow, now: Date): Promise<'sent' | 'skipped' | 'failed'> {
    const skip = async () => {
      await this.ledger.finish(pointer, 'skipped')
      return 'skipped' as const
    }
    if (now.getTime() - row.dueAt.getTime() > SEND_WINDOW_MS) return skip()
    // Read from the user's own partition: a device that moved to another account is not found here.
    const found = await this.devices.get(pointer.userId, row.installId)
    if (!found || !found.target.token) return skip()
    if (!reminderSettings(found.device.preferences).tripReminders) return skip()
    const trip = await this.trips.getLatest(pointer.userId, row.tripId)
    if (!trip || isFreshLocalSchedule(found.device.preferences, trip)) return skip()

    const result = await this.sender.send(found.target, {
      ...REMINDER_LOC_KEYS[row.kind],
      locArgs: row.locArgs,
      kind: row.kind,
      threadId: row.tripId,
      data: { tripId: row.tripId, destinationId: row.destinationId },
      collapseId: row.reminderId,
      expiresAt: new Date(row.dueAt.getTime() + SEND_WINDOW_MS),
    })
    if (result.kind === 'delivered') {
      await this.ledger.finish(pointer, 'sent')
      return 'sent'
    }
    if (result.kind === 'token_invalid') {
      // APNs will never accept this token again; stop keeping it (the device upsert marks a reschedule).
      await this.devices.remove(pointer.userId, row.installId, found.target.token)
      return skip()
    }
    console.warn(`reminder ${row.reminderId} not sent: ${result.status ?? '-'} ${result.reason}`)
    await this.ledger.release(pointer)
    return 'failed'
  }
}

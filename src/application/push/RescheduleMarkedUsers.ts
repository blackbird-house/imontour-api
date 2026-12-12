import { SEND_WINDOW_MS, planReminders, type PlannedReminder } from '../../domain/push/Reminder.js'
import type { Clock } from '../ports/Clock.js'
import type { ReminderIds, ReminderLedger, RescheduleMark, WorkBudget } from './ReminderLedger.js'

/** Marks read per query. */
const MARK_BATCH = 25

export type RescheduleReport = {
  users: number
  added: number
  moved: number
  dropped: number
  /** Users that threw; their marks stay for the next tick. */
  errors: number
  finished: boolean
}

/**
 * Tick step 1: recomputes the reminders of every user marked for rescheduling and brings their ledger in line,
 * diffing the wanted reminders with the stored rows. It adds missing rows (never recreating one already sent,
 * claimed or skipped), moves a pending row whose due time changed, and drops pending rows no longer wanted. The
 * mark is cleared only when the user is done and was not marked again meanwhile; when the budget runs out the mark
 * stays, and the next tick starts that user again (every step is safe to repeat).
 *
 * Reminders are planned from the start of the send window, not from now, so a pending reminder that is due but
 * still sendable is wanted, and kept for the send step, rather than dropped. A user that throws is logged by id,
 * keeps their mark and is skipped for the rest of the tick; the others go on.
 */
export class RescheduleMarkedUsers {
  constructor(
    private readonly ledger: ReminderLedger,
    private readonly ids: ReminderIds,
    private readonly clock: Clock,
    private readonly budget: WorkBudget,
  ) {}

  async execute(): Promise<RescheduleReport> {
    const report: RescheduleReport = { users: 0, added: 0, moved: 0, dropped: 0, errors: 0, finished: false }
    const seen = new Set<string>()
    for (;;) {
      if (!(await this.budget.next())) return report
      // A user marked again while we worked comes back here; once a batch holds only users done this tick,
      // their new marks wait for the next tick.
      const marks = (await this.ledger.marked(MARK_BATCH)).filter((m) => !seen.has(`${m.userId}@${m.markedAt}`))
      if (marks.length === 0) {
        report.finished = true
        return report
      }
      for (const mark of marks) {
        let done: boolean
        try {
          done = await this.reschedule(mark, report)
        } catch (err) {
          console.error(`reschedule of user ${mark.userId} failed: ${(err as Error).name}: ${(err as Error).message}`)
          seen.add(`${mark.userId}@${mark.markedAt}`)
          report.errors += 1
          continue
        }
        if (!done) return report
        seen.add(`${mark.userId}@${mark.markedAt}`)
        report.users += 1
      }
    }
  }

  /** False when the budget ran out before the user was done. */
  private async reschedule(mark: RescheduleMark, report: RescheduleReport): Promise<boolean> {
    if (!(await this.budget.next())) return false
    const { trips, devices, rows } = await this.ledger.loadUser(mark.userId)
    const wanted = new Map<string, PlannedReminder>()
    for (const r of planReminders(trips, devices, new Date(this.clock.now().getTime() - SEND_WINDOW_MS)))
      wanted.set(this.ids.reminderId(r.key), r)
    const stored = new Map(rows.map((r) => [r.reminderId, r]))

    for (const [reminderId, r] of wanted) {
      const row = stored.get(reminderId)
      if (row && (row.state !== 'pending' || row.dueAt.getTime() === r.dueAt.getTime())) continue
      if (!(await this.budget.next())) return false
      if (!row) {
        const { key: _key, ...fields } = r
        await this.ledger.add(mark.userId, { reminderId, ...fields })
        report.added += 1
      } else if (await this.ledger.move(mark.userId, reminderId, row.dueAt, r.dueAt)) {
        report.moved += 1
      }
    }
    for (const row of rows) {
      if (row.state !== 'pending' || wanted.has(row.reminderId)) continue
      if (!(await this.budget.next())) return false
      if (await this.ledger.drop(mark.userId, row.reminderId, row.dueAt)) report.dropped += 1
    }
    await this.ledger.clearMark(mark)
    return true
  }
}

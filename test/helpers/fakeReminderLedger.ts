/**
 * In-memory ReminderLedger with the same conditions as DynamoReminderLedger: add only when absent, move and drop
 * only while pending, claim a pending row or one whose lease ran out, clear a mark only if it was not renewed.
 * Users' trips and devices are set directly, as the reschedule reads them.
 */

import type { ReminderDevice, ReminderTrip } from '../../src/domain/push/Reminder.js'
import type {
  ClaimResult,
  DuePointer,
  LedgerRow,
  ReminderIds,
  ReminderLedger,
  RescheduleMark,
  UserReminderSources,
  WorkBudget,
} from '../../src/application/push/ReminderLedger.js'

type StoredRow = LedgerRow & { leaseUntil?: Date }

export class MemoryReminderLedger implements ReminderLedger {
  readonly marks = new Map<string, string>()
  readonly rows = new Map<string, Map<string, StoredRow>>()
  /** Due pointers by `${userId}/${reminderId}` → dueAt. */
  readonly pointers = new Map<string, Date>()
  readonly sources = new Map<string, { trips: ReminderTrip[]; devices: ReminderDevice[] }>()
  private markClock = 0
  /** Runs inside `loadUser`, to simulate a change landing while a reschedule is in progress. */
  duringLoad: (() => void) | undefined

  async mark(userIds: string[]): Promise<void> {
    for (const id of userIds) this.marks.set(id, String(++this.markClock).padStart(6, '0'))
  }

  async marked(limit: number): Promise<RescheduleMark[]> {
    return [...this.marks].slice(0, limit).map(([userId, markedAt]) => ({ userId, markedAt }))
  }

  async loadUser(userId: string): Promise<UserReminderSources> {
    this.duringLoad?.()
    const s = this.sources.get(userId) ?? { trips: [], devices: [] }
    return { ...structuredClone(s), rows: [...this.userRows(userId).values()].map((r) => ({ ...r })) }
  }

  async add(userId: string, row: Omit<LedgerRow, 'state'>): Promise<void> {
    const rows = this.userRows(userId)
    if (rows.has(row.reminderId)) return
    rows.set(row.reminderId, { ...row, state: 'pending' })
    this.pointers.set(`${userId}/${row.reminderId}`, row.dueAt)
  }

  async move(userId: string, reminderId: string, _from: Date, to: Date): Promise<boolean> {
    const row = this.userRows(userId).get(reminderId)
    if (row?.state !== 'pending') return false
    row.dueAt = to
    this.pointers.set(`${userId}/${reminderId}`, to)
    return true
  }

  async drop(userId: string, reminderId: string): Promise<boolean> {
    const row = this.userRows(userId).get(reminderId)
    if (row?.state !== 'pending') return false
    this.userRows(userId).delete(reminderId)
    this.pointers.delete(`${userId}/${reminderId}`)
    return true
  }

  async clearMark(mark: RescheduleMark): Promise<void> {
    if (this.marks.get(mark.userId) === mark.markedAt) this.marks.delete(mark.userId)
  }

  async due(from: Date, to: Date): Promise<DuePointer[]> {
    return [...this.pointers]
      .filter(([, d]) => d >= from && d <= to)
      .sort(([, a], [, b]) => a.getTime() - b.getTime())
      .map(([k, dueAt]) => {
        const [userId, reminderId] = k.split('/') as [string, string]
        return { userId, reminderId, dueAt }
      })
  }

  async claim(p: DuePointer, now: Date, leaseUntil: Date): Promise<ClaimResult> {
    const row = this.userRows(p.userId).get(p.reminderId)
    if (!row) return { kind: 'missing' }
    if (row.state === 'sent' || row.state === 'skipped') return { kind: 'finished' }
    if (row.state === 'sending' && row.leaseUntil! >= now) return { kind: 'taken' }
    row.state = 'sending'
    row.leaseUntil = leaseUntil
    return { kind: 'claimed', row: { ...row } }
  }

  async finish(p: DuePointer, state: 'sent' | 'skipped'): Promise<void> {
    const row = this.userRows(p.userId).get(p.reminderId)!
    row.state = state
    this.pointers.delete(`${p.userId}/${p.reminderId}`)
  }

  async release(p: DuePointer): Promise<void> {
    const row = this.userRows(p.userId).get(p.reminderId)!
    row.state = 'pending'
    delete row.leaseUntil
  }

  async deletePointer(p: DuePointer): Promise<void> {
    this.pointers.delete(`${p.userId}/${p.reminderId}`)
  }

  /** Deletes the user's partition, as account deletion does (marks and pointers stay). */
  deleteUser(userId: string): void {
    this.rows.delete(userId)
    this.sources.delete(userId)
  }

  userRows(userId: string): Map<string, StoredRow> {
    let rows = this.rows.get(userId)
    if (!rows) this.rows.set(userId, (rows = new Map()))
    return rows
  }
}

/** Allows `steps` calls to `next()`, then refuses; `Infinity` by default. */
export class StepBudget implements WorkBudget {
  used = 0
  constructor(public steps = Infinity) {}
  async next(): Promise<boolean> {
    if (this.used >= this.steps) return false
    this.used += 1
    return true
  }
}

/** The key itself, so tests can read it. */
export const plainReminderIds: ReminderIds = { reminderId: (key) => key }

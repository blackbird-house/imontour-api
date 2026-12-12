/**
 * Driven ports of the reminder scheduler (docs/push/decisions.md, decision 2): the ledger that makes each
 * reminder go once, the reschedule marks that say whose reminders need recomputing, and the budget that paces
 * one tick.
 */

import type { ReminderDevice, ReminderKind, ReminderTrip } from '../../domain/push/Reminder.js'

/** `pending` until a tick claims it (`sending`), then `sent` or `skipped`; a failed send goes back to `pending`. */
export type ReminderState = 'pending' | 'sending' | 'sent' | 'skipped'

export type LedgerRow = {
  reminderId: string
  installId: string
  tripId: string
  destinationId: string
  kind: ReminderKind
  localDate: string
  dueAt: Date
  locArgs: string[]
  state: ReminderState
}

/** A user whose reminders must be recomputed, and when that was asked (so a later mark is not lost). */
export type RescheduleMark = { userId: string; markedAt: string }

/** Where the tick finds a reminder that is due. */
export type DuePointer = { userId: string; reminderId: string; dueAt: Date }

/** Everything a reschedule reads of one user, in one pass over their partition. */
export type UserReminderSources = { trips: ReminderTrip[]; devices: ReminderDevice[]; rows: LedgerRow[] }

export type ClaimResult =
  | { kind: 'claimed'; row: LedgerRow }
  /** No ledger row (the account was deleted): the pointer is stale. */
  | { kind: 'missing' }
  /** Already `sent` or `skipped`: the pointer is stale. */
  | { kind: 'finished' }
  /** Another tick holds it and its lease has not run out. */
  | { kind: 'taken' }

/** Marks a user for rescheduling. Called in the same request as the change, before it. */
/**
 * The second mark, after a write that already succeeded: best effort, so a throttled mark never turns a stored
 * change into an error (the mark made before the write already covers a crash).
 */
export async function markAfterWrite(marker: RescheduleMarker, userId: string): Promise<void> {
  try {
    await marker.mark([userId])
  } catch (err) {
    console.warn(`reschedule mark after write failed for user ${userId}: ${(err as Error).name}`)
  }
}

export interface RescheduleMarker {
  mark(userIds: string[]): Promise<void>
}

export interface ReminderLedger extends RescheduleMarker {
  /** Up to `limit` users marked for rescheduling. */
  marked(limit: number): Promise<RescheduleMark[]>
  loadUser(userId: string): Promise<UserReminderSources>
  /** Adds a pending row and its due pointer, unless a row with that id exists in any state. */
  add(userId: string, row: Omit<LedgerRow, 'state'>): Promise<void>
  /** Moves a pending row to a new due time with its pointer. False when it is no longer pending. */
  move(userId: string, reminderId: string, from: Date, to: Date): Promise<boolean>
  /** Deletes a pending row and its pointer. False when it is no longer pending. */
  drop(userId: string, reminderId: string, dueAt: Date): Promise<boolean>
  /** Removes the mark unless it was marked again after `mark.markedAt`. */
  clearMark(mark: RescheduleMark): Promise<void>

  /** Pointers due in [from, to], oldest first. */
  due(from: Date, to: Date): Promise<DuePointer[]>
  /** Takes a pending row, or a `sending` one whose lease ended before `now`, until `leaseUntil`. */
  claim(pointer: DuePointer, now: Date, leaseUntil: Date): Promise<ClaimResult>
  /** Marks a claimed row `sent` or `skipped` and deletes its pointer. */
  finish(pointer: DuePointer, state: 'sent' | 'skipped'): Promise<void>
  /** Puts a claimed row back to `pending`, for a later tick. */
  release(pointer: DuePointer): Promise<void>
  deletePointer(pointer: DuePointer): Promise<void>
}

/** Paces one tick: the ledger adapter reports what each call cost, and the use cases ask before each step. */
export interface WorkBudget {
  /** Waits as long as pacing needs, then says whether there is budget and time for one more step. */
  next(): Promise<boolean>
}

/** The reminder's id from its key: stable, short enough for `apns-collapse-id` (at most 64 bytes). */
export interface ReminderIds {
  reminderId(key: string): string
}

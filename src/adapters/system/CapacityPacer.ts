/**
 * Paces the push tick (decision 2): the ledger adapter reports the capacity each call used, and `next()` waits
 * until the average stays at or under the allowed read and write rates, then refuses once that wait would pass the
 * deadline. With rates at half the table's provisioned capacity, the tick never takes more than half of it, and
 * whatever is left waits for the next tick.
 */

import type { Clock } from '../../application/ports/Clock.js'
import type { WorkBudget } from '../../application/push/ReminderLedger.js'
import type { ConsumedUnits } from '../dynamo/DynamoReminderLedger.js'

export type PacerOptions = {
  clock: Clock
  /** Capacity units per second the tick may use. */
  readPerSecond: number
  writePerSecond: number
  /** No step starts at or after this instant. */
  deadline: Date
  sleep?: (ms: number) => Promise<void>
}

export class CapacityPacer implements WorkBudget {
  private read = 0
  private write = 0
  private readonly startedAt: number

  constructor(private readonly options: PacerOptions) {
    this.startedAt = options.clock.now().getTime()
  }

  /** Counts what a call used. */
  readonly record = (units: ConsumedUnits): void => {
    this.read += units.read
    this.write += units.write
  }

  async next(): Promise<boolean> {
    const { clock, readPerSecond, writePerSecond, deadline } = this.options
    const now = clock.now().getTime()
    // The earliest time at which what we used so far is within the allowed rates.
    const readyAt = this.startedAt + 1000 * Math.max(this.read / readPerSecond, this.write / writePerSecond)
    const wait = Math.max(0, readyAt - now)
    if (now + wait >= deadline.getTime()) return false
    if (wait > 0) await (this.options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(wait)
    return true
  }
}

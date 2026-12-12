import type { RescheduleMarkedUsers, RescheduleReport } from './RescheduleMarkedUsers.js'
import type { SendDueReminders, SendReport } from './SendDueReminders.js'

export type TickReport = { reschedule: RescheduleReport; send: SendReport | null }

/**
 * One tick of the push scheduler (decision 1), every 15 minutes: reschedule the marked users, then send what is
 * due. Both steps share one budget, so a busy reschedule leaves the rest for the next tick. With push not
 * configured (no APNs credentials) the ledger is still kept, and nothing is sent.
 */
export class RunPushTick {
  constructor(
    private readonly reschedule: RescheduleMarkedUsers,
    private readonly send: SendDueReminders | null,
  ) {}

  async execute(): Promise<TickReport> {
    const reschedule = await this.reschedule.execute()
    const send = this.send ? await this.send.execute() : null
    return { reschedule, send }
  }
}

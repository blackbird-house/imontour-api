import type { AnnouncementReport, SendAnnouncements } from './SendAnnouncements.js'
import type { RescheduleMarkedUsers, RescheduleReport } from './RescheduleMarkedUsers.js'
import type { SendDueReminders, SendReport } from './SendDueReminders.js'

export type TickReport = {
  reschedule: RescheduleReport
  send: SendReport | null
  announcements: AnnouncementReport | null
}

/**
 * One tick of the push scheduler (decision 1), every 15 minutes: reschedule the marked users, send the due
 * reminders, then continue the due announcements. The steps share one budget, so a busy one leaves the rest for
 * the next tick. With push not configured (no APNs credentials) the ledger is still kept, and nothing is sent.
 */
export class RunPushTick {
  constructor(
    private readonly reschedule: RescheduleMarkedUsers,
    private readonly send: SendDueReminders | null,
    private readonly announce: SendAnnouncements | null,
  ) {}

  async execute(): Promise<TickReport> {
    const reschedule = await this.reschedule.execute()
    const send = this.send ? await this.send.execute() : null
    const announcements = this.announce ? await this.announce.execute() : null
    return { reschedule, send, announcements }
  }
}

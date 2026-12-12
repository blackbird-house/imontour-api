import { localizedText, matchesAudience, type AudienceMember } from '../../domain/push/Announcement.js'
import type { PushResult } from '../../domain/devices/Push.js'
import type { DeviceRepository } from '../devices/DeviceRepository.js'
import type { Clock } from '../ports/Clock.js'
import type { PushSender } from '../ports/PushSender.js'
import type { AnnouncementStore, StoredAnnouncement } from './Announcements.js'
import type { WorkBudget } from './ReminderLedger.js'

export type AnnouncementReport = {
  sent: number
  skipped: number
  failed: number
  errors: number
  finished: boolean
}

type Outcome = 'sent' | 'skipped' | 'failed' | 'retry'

/** Ticks a device may fail on before the announcement moves past it. */
const MAX_ATTEMPTS = 3

/** How long APNs keeps trying an offline device. */
const APNS_EXPIRY_MS = 24 * 60 * 60 * 1000

/** A failure on Apple's side or ours, worth another try; anything else would fail the same way again. */
const isRetryable = (result: PushResult & { kind: 'failed' }) =>
  result.status === null || result.status === 403 || result.status === 429 || result.status >= 500

/**
 * Tick step 3: continues the announcements that are due, a page of the audience at a time, from each one's cursor.
 * A device is recorded before it is sent to, so a retried or overlapping tick never sends it twice (a crash in
 * between loses that one). A retryable failure takes the record back and stops that announcement until the next
 * tick (an unanswered request may so be sent again; the collapse id replaces it on the phone). A device that fails
 * on {@link MAX_ATTEMPTS} ticks is left behind and counted as an error, so one device never holds up the rest. A
 * finished announcement is deleted.
 */
export class SendAnnouncements {
  constructor(
    private readonly store: AnnouncementStore,
    private readonly devices: DeviceRepository,
    private readonly sender: PushSender,
    private readonly clock: Clock,
    private readonly budget: WorkBudget,
  ) {}

  async execute(): Promise<AnnouncementReport> {
    const report: AnnouncementReport = { sent: 0, skipped: 0, failed: 0, errors: 0, finished: false }
    for (const announcement of await this.store.due(this.clock.now())) {
      if (!(await this.send(announcement, report))) return report
    }
    report.finished = true
    return report
  }

  /** False when the budget ran out. */
  private async send(announcement: StoredAnnouncement, report: AnnouncementReport): Promise<boolean> {
    let cursor = announcement.afterInstallId
    const save = async () => {
      if (cursor !== null && cursor !== announcement.afterInstallId) await this.store.advance(announcement, cursor)
    }
    for (;;) {
      if (!(await this.budget.next())) return (await save(), false)
      const page = await this.store.audience(cursor)
      for (const member of page.members) {
        if (matchesAudience(member, announcement)) {
          if (!(await this.budget.next())) return (await save(), false)
          const attempt = announcement.stuck?.installId === member.installId ? announcement.stuck.attempts + 1 : 1
          let outcome: Outcome
          try {
            outcome = await this.deliver(announcement, member, attempt >= MAX_ATTEMPTS)
          } catch (err) {
            console.error(
              `announcement ${announcement.id} to install ${member.installId} failed: ${(err as Error).name}: ${(err as Error).message}`,
            )
            report.errors += 1
            return (await save(), true)
          }
          if (outcome === 'retry') {
            report.failed += 1
            await this.store.markStuck(announcement, member.installId, attempt)
            return (await save(), true)
          }
          if (outcome === 'failed' && attempt >= MAX_ATTEMPTS) report.errors += 1
          report[outcome] += 1
        }
        cursor = member.installId
      }
      if (page.next === null) {
        await this.store.remove(announcement)
        return true
      }
      cursor = page.next
    }
  }

  private async deliver(
    announcement: StoredAnnouncement,
    member: AudienceMember,
    lastAttempt: boolean,
  ): Promise<Outcome> {
    // The audience item can be a moment old: the device record decides.
    const found = await this.devices.get(member.userId, member.installId)
    if (!found || !found.target.token || found.target.topic === null || found.device.preferences.announcements !== true)
      return 'skipped'
    const now = this.clock.now()
    if (!(await this.store.claimSend(announcement.id, member.installId, now))) return 'skipped'

    const result = await this.sender.send(found.target, {
      title: localizedText(announcement.title, found.device.locale),
      body: localizedText(announcement.body, found.device.locale),
      kind: 'announcement',
      collapseId: announcement.id,
      expiresAt: new Date(now.getTime() + APNS_EXPIRY_MS),
    })
    if (result.kind === 'delivered') return 'sent'
    if (result.kind === 'token_invalid') {
      await this.devices.remove(member.userId, member.installId, found.target.token)
      return 'skipped'
    }
    console.warn(`announcement ${announcement.id} not sent: ${result.status ?? '-'} ${result.reason}`)
    // On the last attempt the record stays, so the device is not tried again.
    if (!isRetryable(result) || lastAttempt) return 'failed'
    await this.store.unclaimSend(announcement.id, member.installId)
    return 'retry'
  }
}

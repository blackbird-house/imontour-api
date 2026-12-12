import {
  ANNOUNCEMENT_MAX_AHEAD_MS,
  InvalidAnnouncementError,
  matchesAudience,
  type AnnouncementContent,
  type AudienceFilters,
} from '../../domain/push/Announcement.js'
import type { Clock } from '../ports/Clock.js'
import type { IdGenerator } from '../ports/IdGenerator.js'
import { AnnouncementRateLimitedError, type AnnouncementStore } from './Announcements.js'

export type CreateAnnouncementInput = AnnouncementContent & {
  /** Defaults to now; a past time means now. */
  sendAt?: Date
  dryRun: boolean
}

export type CreateAnnouncementResult =
  { dryRun: true; devices: number } | { dryRun: false; devices: number; id: string; sendAt: Date }

/**
 * Accepts an announcement for the tick to send. `devices` is how many it would reach right now; a dry run only
 * answers that, storing nothing and not counting against the daily limit.
 */
export class CreateAnnouncement {
  constructor(
    private readonly store: AnnouncementStore,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async execute(input: CreateAnnouncementInput): Promise<CreateAnnouncementResult> {
    const now = this.clock.now()
    const { dryRun, sendAt: requested, ...content } = input
    const sendAt = requested && requested > now ? requested : now
    if (sendAt.getTime() - now.getTime() > ANNOUNCEMENT_MAX_AHEAD_MS) {
      throw new InvalidAnnouncementError('sendAt: at most 30 days ahead')
    }
    const devices = await this.count(content)
    if (dryRun) return { dryRun: true, devices }

    const announcement = { ...content, id: this.ids.newId(), sendAt }
    const stored = await this.store.create(announcement, now)
    if (!stored.accepted) {
      throw new AnnouncementRateLimitedError(Math.ceil((stored.retryAt.getTime() - now.getTime()) / 1000))
    }
    return { dryRun: false, devices, id: announcement.id, sendAt }
  }

  private async count(filters: AudienceFilters): Promise<number> {
    let devices = 0
    let after: string | null = null
    do {
      const page = await this.store.audience(after)
      devices += page.members.filter((m) => matchesAudience(m, filters)).length
      after = page.next
    } while (after !== null)
    return devices
  }
}

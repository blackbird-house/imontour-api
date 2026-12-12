/**
 * Driven port of the announcement tool (docs/push/decisions.md, decision 5): the stored announcements with their
 * cursor, the daily limit, the audience of devices that have announcements on, and the per-device record that
 * makes each one go once.
 */

import type { Announcement, AudienceMember } from '../../domain/push/Announcement.js'

/** A stored announcement and how far through the audience it got (the last install handled). */
export type StoredAnnouncement = Announcement & {
  afterInstallId: string | null
  /** The install the last tick stopped at after a retryable failure, and on how many ticks it has. */
  stuck: { installId: string; attempts: number } | null
}

export type AudiencePage = {
  members: AudienceMember[]
  /** Read on after this install; null when the audience is done. */
  next: string | null
}

export interface AnnouncementStore {
  /**
   * Stores it, unless one was already accepted in the last 24 hours (a conditional write, so two concurrent
   * requests cannot both pass). Returns when the next one is allowed in that case.
   */
  create(announcement: Announcement, now: Date): Promise<{ accepted: true } | { accepted: false; retryAt: Date }>
  /** Announcements whose `sendAt` has come and that are still alive, oldest first. */
  due(now: Date): Promise<StoredAnnouncement[]>
  /** Saves the cursor. Does nothing if the announcement is gone. */
  advance(announcement: Announcement, afterInstallId: string): Promise<void>
  /** Records that a tick stopped at this install. Does nothing if the announcement is gone. */
  markStuck(announcement: Announcement, installId: string, attempts: number): Promise<void>
  remove(announcement: Announcement): Promise<void>

  /** A page of devices with announcements on, in install order, expired ones left out. */
  audience(after: string | null): Promise<AudiencePage>

  /** Records that this device gets this announcement; false when it already has. */
  claimSend(announcementId: string, installId: string, now: Date): Promise<boolean>
  /** Takes the record back after a send that did not happen, so a later tick tries again. */
  unclaimSend(announcementId: string, installId: string): Promise<void>
}

/** A second announcement within 24 hours. */
export class AnnouncementRateLimitedError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('One announcement is allowed every 24 hours')
    this.name = 'AnnouncementRateLimitedError'
  }
}

import { NotFoundError } from '../../domain/shared/errors.js'
import { assertCurrentRevision, type Trip } from '../../domain/trips/Trip.js'
import type { Clock } from '../ports/Clock.js'
import { markAfterWrite, type RescheduleMarker } from '../push/ReminderLedger.js'
import type { TripRepository } from './TripRepository.js'

export type RenameTripInput = {
  userId: string
  tripId: string
  name: string | null
  /** Optional: when given, the rename only goes ahead on that revision. */
  expectedRevision?: number
}

/** Renames a trip. With an expected revision, the revision rule applies as for a replace. */
export class RenameTrip {
  constructor(
    private readonly trips: TripRepository,
    private readonly clock: Clock,
    private readonly reschedule: RescheduleMarker,
  ) {}

  async execute({ userId, tripId, name, expectedRevision }: RenameTripInput): Promise<Trip> {
    if (expectedRevision !== undefined) {
      const stored = await this.trips.getLatest(userId, tripId)
      if (!stored) throw new NotFoundError()
      assertCurrentRevision(stored, expectedRevision)
    }
    await this.reschedule.mark([userId])
    const trip = await this.trips.rename(userId, tripId, name, this.clock.now(), expectedRevision)
    if (!trip) throw new NotFoundError()
    await markAfterWrite(this.reschedule, userId)
    return trip
  }
}

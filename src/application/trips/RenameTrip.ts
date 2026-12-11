import { NotFoundError } from '../../domain/shared/errors.js'
import { assertCurrentRevision, type Trip } from '../../domain/trips/Trip.js'
import type { Clock } from '../ports/Clock.js'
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
  ) {}

  async execute({ userId, tripId, name, expectedRevision }: RenameTripInput): Promise<Trip> {
    if (expectedRevision !== undefined) {
      const stored = await this.trips.getLatest(userId, tripId)
      if (!stored) throw new NotFoundError()
      assertCurrentRevision(stored, expectedRevision)
    }
    const trip = await this.trips.rename(userId, tripId, name, this.clock.now(), expectedRevision)
    if (!trip) throw new NotFoundError()
    return trip
  }
}

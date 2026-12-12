import { NotFoundError } from '../../domain/shared/errors.js'
import { RevisionRequiredError } from '../../domain/trips/errors.js'
import { assertCurrentRevision, assertValidTripDocument, type Trip, type TripInput } from '../../domain/trips/Trip.js'
import type { Clock } from '../ports/Clock.js'
import { markAfterWrite, type RescheduleMarker } from '../push/ReminderLedger.js'
import type { TripRepository } from './TripRepository.js'

export type ReplaceTripInput = {
  userId: string
  tripId: string
  /** The revision the caller read and now replaces. Undefined when the caller did not say. */
  expectedRevision: number | undefined
  input: TripInput
}

/**
 * Replaces a whole trip document. The caller must name the revision it replaces (RevisionRequiredError);
 * the stored revision is compared with it here (StaleRevisionError), and the conditional write in the
 * repository only guards against a write that lands between this read and ours.
 */
export class ReplaceTrip {
  constructor(
    private readonly trips: TripRepository,
    private readonly clock: Clock,
    private readonly reschedule: RescheduleMarker,
  ) {}

  async execute({ userId, tripId, expectedRevision, input }: ReplaceTripInput): Promise<Trip> {
    assertValidTripDocument(input)
    if (expectedRevision === undefined) throw new RevisionRequiredError()
    const stored = await this.trips.getLatest(userId, tripId)
    if (!stored) throw new NotFoundError()
    assertCurrentRevision(stored, expectedRevision)
    await this.reschedule.mark([userId])
    const trip = await this.trips.replace(userId, tripId, expectedRevision, input, this.clock.now())
    if (!trip) throw new NotFoundError()
    await markAfterWrite(this.reschedule, userId)
    return trip
  }
}

import { newTrip, type Trip, type TripInput } from '../../domain/trips/Trip.js'
import type { Clock } from '../ports/Clock.js'
import type { IdGenerator } from '../ports/IdGenerator.js'
import { markAfterWrite, type RescheduleMarker } from '../push/ReminderLedger.js'
import type { TripRepository } from './TripRepository.js'

export type CreateTripInput = { userId: string; input: TripInput }

/**
 * Creates a trip at revision 1, keeping the client's id when it sent one.
 * Throws InvalidTripError for a document that breaks a rule, DuplicateTripError when the id is taken.
 */
export class CreateTrip {
  constructor(
    private readonly trips: TripRepository,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
    private readonly reschedule: RescheduleMarker,
  ) {}

  async execute({ userId, input }: CreateTripInput): Promise<Trip> {
    const trip = newTrip(input.id ?? this.ids.newId(), input, this.clock.now())
    await this.reschedule.mark([userId])
    await this.trips.create(userId, trip)
    await markAfterWrite(this.reschedule, userId)
    return trip
  }
}

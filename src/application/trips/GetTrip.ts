import { NotFoundError } from '../../domain/shared/errors.js'
import type { Trip } from '../../domain/trips/Trip.js'
import type { TripRepository } from './TripRepository.js'

export type GetTripInput = { userId: string; tripId: string }

/** One of the user's trips. Throws NotFoundError when it does not exist. */
export class GetTrip {
  constructor(private readonly trips: TripRepository) {}

  async execute(input: GetTripInput): Promise<Trip> {
    const trip = await this.trips.get(input.userId, input.tripId)
    if (!trip) throw new NotFoundError()
    return trip
  }
}

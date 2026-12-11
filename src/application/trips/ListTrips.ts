import { summarize, type TripSummary } from '../../domain/trips/Trip.js'
import type { Cursor, Page } from '../shared/Page.js'
import type { TripRepository } from './TripRepository.js'

export type ListTripsInput = { userId: string; limit: number; cursor?: Cursor }

/** One page of the user's trips as list summaries. */
export class ListTrips {
  constructor(private readonly trips: TripRepository) {}

  async execute(input: ListTripsInput): Promise<Page<TripSummary>> {
    const page = await this.trips.list(input.userId, { limit: input.limit, cursor: input.cursor })
    return { items: page.items.map(summarize), nextCursor: page.nextCursor }
  }
}

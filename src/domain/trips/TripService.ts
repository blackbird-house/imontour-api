/**
 * Trip use cases.
 * All business rules live here. No HTTP, no AWS, no DynamoDB.
 */

import { DuplicateTripError, NotFoundError, PreconditionRequiredError, StaleRevisionError } from '../shared/errors.js'
import type { Cursor } from '../shared/Cursor.js'
import type { Trip, TripInput, TripSummary } from './Trip.js'
import type { Page, TripRepository } from './TripRepository.js'

export type ListTripsInput = { userId: string; limit: number; cursor?: Cursor }
export type GetTripInput = { userId: string; tripId: string }
export type CreateTripInput = { userId: string; input: TripInput }
export type ReplaceTripInput = {
  userId: string
  tripId: string
  /** Parsed revision from If-Match. Undefined means header was absent. */
  ifMatch: number | undefined
  input: TripInput
}
export type RenameTripInput = {
  userId: string
  tripId: string
  name: string | null
  ifMatch?: number
}
export type DeleteTripInput = { userId: string; tripId: string }

export class TripService {
  constructor(private readonly repo: TripRepository) {}

  async list(input: ListTripsInput): Promise<Page<TripSummary>> {
    return this.repo.list(input.userId, { limit: input.limit, cursor: input.cursor })
  }

  async get(input: GetTripInput): Promise<Trip> {
    const trip = await this.repo.get(input.userId, input.tripId)
    if (!trip) throw new NotFoundError()
    return trip
  }

  async create(input: CreateTripInput): Promise<Trip> {
    // DuplicateTripError propagates as-is; the HTTP layer translates it to 409.
    return this.repo.create(input.userId, input.input)
  }

  async replace(input: ReplaceTripInput): Promise<Trip> {
    if (input.ifMatch === undefined) throw new PreconditionRequiredError()
    const trip = await this.repo.replace(input.userId, input.tripId, input.ifMatch, input.input)
    if (!trip) throw new NotFoundError()
    return trip
  }

  async rename(input: RenameTripInput): Promise<Trip> {
    const trip = await this.repo.rename(input.userId, input.tripId, input.name, input.ifMatch)
    if (!trip) throw new NotFoundError()
    return trip
  }

  async delete(input: DeleteTripInput): Promise<void> {
    const deleted = await this.repo.remove(input.userId, input.tripId)
    if (!deleted) throw new NotFoundError()
  }
}

/** Driven port: persistence contract for trips. Implemented by adapters/dynamo/DynamoTripRepository. */

import type { Trip, TripInput } from '../../domain/trips/Trip.js'
import type { Page, PageRequest } from '../shared/Page.js'

export interface TripRepository {
  /** The user's trips, newest first within a page. Throws InvalidCursorError for a cursor it did not issue. */
  list(userId: string, page: PageRequest): Promise<Page<Trip>>
  get(userId: string, tripId: string): Promise<Trip | null>
  /** Like `get`, but never returns an older version than the last write: read this before a conditional write. */
  getLatest(userId: string, tripId: string): Promise<Trip | null>
  /** Stores a new trip. Throws DuplicateTripError when the user already has a trip with its id. */
  create(userId: string, trip: Trip): Promise<void>
  /**
   * Replaces the full trip document and bumps the revision, only while the stored revision is still
   * `expectedRevision` (the race guard behind the use case's revision check). Returns the updated trip, or null
   * when the trip does not exist; throws StaleRevisionError when another write got there first.
   */
  replace(
    userId: string,
    tripId: string,
    expectedRevision: number,
    input: TripInput,
    updatedAt: Date,
  ): Promise<Trip | null>
  /**
   * Updates only the name and bumps the revision. Returns the updated trip, or null when the trip does not exist.
   * With `expectedRevision`, writes only while that is the stored revision and throws StaleRevisionError otherwise.
   */
  rename(
    userId: string,
    tripId: string,
    name: string | null,
    updatedAt: Date,
    expectedRevision?: number,
  ): Promise<Trip | null>
  /** Returns true when the trip existed and was deleted. */
  remove(userId: string, tripId: string): Promise<boolean>
}

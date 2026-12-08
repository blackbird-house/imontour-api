/**
 * Port: persistence contract for trips.
 * Infrastructure implements this; application and domain depend only on this interface.
 */

import type { Cursor } from '../shared/Cursor.js'
import type { Trip, TripInput, TripSummary } from './Trip.js'

export type Page<T> = {
  items: T[]
  nextCursor: Cursor | null
}

export interface TripRepository {
  list(userId: string, opts: { limit: number; cursor?: Cursor }): Promise<Page<TripSummary>>
  get(userId: string, tripId: string): Promise<Trip | null>
  create(userId: string, input: TripInput): Promise<Trip>
  /**
   * Replaces the full trip document. Returns the updated trip, or null when
   * the trip does not exist, or throws StaleRevisionError when expectedRevision
   * does not match.
   */
  replace(userId: string, tripId: string, expectedRevision: number, input: TripInput): Promise<Trip | null>
  /**
   * Updates only the name. Returns the updated trip, or null when the trip
   * does not exist. When expectedRevision is supplied, throws StaleRevisionError
   * if the current revision does not match.
   */
  rename(userId: string, tripId: string, name: string | null, expectedRevision?: number): Promise<Trip | null>
  /** Returns true when the trip existed and was deleted. */
  remove(userId: string, tripId: string): Promise<boolean>
}

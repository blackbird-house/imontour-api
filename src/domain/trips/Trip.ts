/**
 * Trip entity, its value objects and its rules: document limits, the revision rule, the list summary.
 * Pure: no I/O, no framework, no AWS.
 */

import { InvalidTripError, StaleRevisionError } from './errors.js'

/** The only trip document schema version this API stores. */
export const CURRENT_SCHEMA_VERSION = 1
/** A trip holds at most this many destinations. */
export const MAX_DESTINATIONS = 200

export type Place = {
  displayName: string
  type: string
  latitude: number
  longitude: number
  geocodeSourceID?: string | null
  countryCode?: string | null
}

export type Timing = {
  mode: string
  startDay?: string | null
  endDay?: string | null
  durationDays?: number | null
  targetYear?: number | null
  targetMonth?: number | null
  isPlaceholder: boolean
}

export type Destination = {
  id: string
  rawInput: string
  color: string
  place: Place
  timing: Timing
}

export type Trip = {
  schemaVersion: typeof CURRENT_SCHEMA_VERSION
  id: string
  name: string | null
  revision: number
  updatedAt: string
  destinations: Destination[]
}

export type TripSummary = {
  id: string
  name: string | null
  destinationCount: number
  placeNames: string[]
  startDay: string | null
  endDay: string | null
  updatedAt: string
}

/** Input for create and replace operations. Checked by {@link assertValidTripDocument}. */
export type TripInput = {
  schemaVersion: number
  id?: string
  name?: string | null
  destinations: Destination[]
}

/** Throws InvalidTripError when the document breaks a document rule. */
export function assertValidTripDocument(
  input: Pick<TripInput, 'schemaVersion' | 'destinations'>,
): asserts input is TripInput & { schemaVersion: typeof CURRENT_SCHEMA_VERSION } {
  if (input.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    throw new InvalidTripError(`schemaVersion: only ${CURRENT_SCHEMA_VERSION} is supported`)
  }
  if (input.destinations.length > MAX_DESTINATIONS) {
    throw new InvalidTripError(`destinations: at most ${MAX_DESTINATIONS} destinations`)
  }
}

/** A new trip at revision 1. Throws InvalidTripError when the document breaks a document rule. */
export function newTrip(id: string, input: TripInput, now: Date): Trip {
  assertValidTripDocument(input)
  return {
    schemaVersion: input.schemaVersion,
    id,
    name: input.name ?? null,
    revision: 1,
    updatedAt: now.toISOString(),
    destinations: input.destinations,
  }
}

/**
 * The revision rule: a write that names the revision it expects only goes ahead when that is the stored
 * revision. Throws StaleRevisionError (with the stored revision) otherwise.
 */
export function assertCurrentRevision(stored: Pick<Trip, 'revision'>, expectedRevision: number): void {
  if (stored.revision !== expectedRevision) throw new StaleRevisionError(stored.revision)
}

/** Builds a list-view summary from a trip. Pure function. */
export function summarize(trip: Pick<Trip, 'id' | 'name' | 'updatedAt' | 'destinations'>): TripSummary {
  const MAX_PLACE_NAMES = 3
  let startDay: string | null = null
  let endDay: string | null = null
  for (const d of trip.destinations) {
    const s = d.timing.startDay
    const e = d.timing.endDay
    if (s != null && (startDay === null || s < startDay)) startDay = s
    if (e != null && (endDay === null || e > endDay)) endDay = e
  }
  return {
    id: trip.id,
    name: trip.name ?? null,
    destinationCount: trip.destinations.length,
    placeNames: trip.destinations.slice(0, MAX_PLACE_NAMES).map((d) => d.place.displayName),
    startDay,
    endDay,
    updatedAt: trip.updatedAt,
  }
}

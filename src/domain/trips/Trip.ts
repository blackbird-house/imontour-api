/**
 * Trip entity and its value objects.
 * Pure types — no I/O, no framework, no AWS.
 */

export const CURRENT_SCHEMA_VERSION = 1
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

/** Input for create and replace operations. */
export type TripInput = {
  schemaVersion: typeof CURRENT_SCHEMA_VERSION
  id?: string
  name?: string | null
  destinations: Destination[]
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

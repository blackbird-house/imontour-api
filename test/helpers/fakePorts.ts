/**
 * Fakes for the application's driven ports, for use-case tests that need no AWS: a settable clock,
 * predictable ids, and an in-memory trip repository that keeps the same rules as DynamoTripRepository
 * (conditional writes on the revision, duplicate ids refused).
 */

import type { Clock } from '../../src/application/ports/Clock.js'
import type { IdGenerator } from '../../src/application/ports/IdGenerator.js'
import type { Page, PageRequest } from '../../src/application/shared/Page.js'
import { InvalidCursorError } from '../../src/application/shared/Page.js'
import type { TripRepository } from '../../src/application/trips/TripRepository.js'
import { DuplicateTripError, StaleRevisionError } from '../../src/domain/trips/errors.js'
import type { Trip, TripInput } from '../../src/domain/trips/Trip.js'

/** A clock that stands still until moved. */
export class FixedClock implements Clock {
  constructor(public current = new Date('2026-12-11T09:00:00.000Z')) {}
  now(): Date {
    return new Date(this.current)
  }
  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms)
  }
}

/** Ids `id-1`, `id-2`, ... in order. */
export class SequentialIds implements IdGenerator {
  private n = 0
  newId(): string {
    this.n += 1
    return `id-${this.n}`
  }
}

/** In-memory TripRepository. `calls` records every method called, in order. */
export class MemoryTripRepository implements TripRepository {
  readonly trips = new Map<string, Trip>()
  readonly calls: string[] = []
  /** Runs right before a conditional write, to simulate another write landing in between. */
  beforeWrite: (() => void) | undefined

  private key = (userId: string, tripId: string) => `${userId}/${tripId}`

  async list(userId: string, { limit, cursor }: PageRequest): Promise<Page<Trip>> {
    this.calls.push('list')
    const start = cursor === undefined ? 0 : Number(cursor)
    if (!Number.isInteger(start) || start < 0) throw new InvalidCursorError()
    const all = [...this.trips.entries()].filter(([k]) => k.startsWith(`${userId}/`)).map(([, t]) => t)
    const items = all.slice(start, start + limit)
    return { items, nextCursor: start + limit < all.length ? String(start + limit) : null }
  }

  async get(userId: string, tripId: string): Promise<Trip | null> {
    this.calls.push('get')
    return this.trips.get(this.key(userId, tripId)) ?? null
  }

  async getLatest(userId: string, tripId: string): Promise<Trip | null> {
    this.calls.push('getLatest')
    return this.trips.get(this.key(userId, tripId)) ?? null
  }

  async create(userId: string, trip: Trip): Promise<void> {
    this.calls.push('create')
    if (this.trips.has(this.key(userId, trip.id))) throw new DuplicateTripError()
    this.trips.set(this.key(userId, trip.id), trip)
  }

  async replace(
    userId: string,
    tripId: string,
    expectedRevision: number,
    input: TripInput,
    updatedAt: Date,
  ): Promise<Trip | null> {
    this.calls.push('replace')
    return this.write(userId, tripId, expectedRevision, (t) => ({
      ...t,
      name: input.name ?? null,
      destinations: input.destinations,
      updatedAt: updatedAt.toISOString(),
    }))
  }

  async rename(
    userId: string,
    tripId: string,
    name: string | null,
    updatedAt: Date,
    expectedRevision?: number,
  ): Promise<Trip | null> {
    this.calls.push('rename')
    return this.write(userId, tripId, expectedRevision, (t) => ({ ...t, name, updatedAt: updatedAt.toISOString() }))
  }

  async remove(userId: string, tripId: string): Promise<boolean> {
    this.calls.push('remove')
    return this.trips.delete(this.key(userId, tripId))
  }

  private write(
    userId: string,
    tripId: string,
    expectedRevision: number | undefined,
    change: (t: Trip) => Trip,
  ): Trip | null {
    this.beforeWrite?.()
    const stored = this.trips.get(this.key(userId, tripId))
    if (!stored) return null
    if (expectedRevision !== undefined && stored.revision !== expectedRevision) {
      throw new StaleRevisionError(stored.revision)
    }
    const next = { ...change(stored), revision: stored.revision + 1 }
    this.trips.set(this.key(userId, tripId), next)
    return next
  }
}

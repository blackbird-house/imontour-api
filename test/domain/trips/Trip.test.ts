import { describe, expect, it } from 'vitest'
import { InvalidTripError, StaleRevisionError } from '../../../src/domain/trips/errors.js'
import {
  assertCurrentRevision,
  assertValidTripDocument,
  CURRENT_SCHEMA_VERSION,
  MAX_DESTINATIONS,
  newTrip,
  summarize,
  type Destination,
} from '../../../src/domain/trips/Trip.js'

function destination(n: number, timing: Partial<Destination['timing']> = {}): Destination {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    rawInput: `Place ${n}`,
    color: 'coral',
    place: { displayName: `Place ${n}`, type: 'city', latitude: 0, longitude: 0 },
    timing: { mode: 'explicitDates', isPlaceholder: false, ...timing },
  }
}

const NOW = new Date('2026-12-11T09:00:00.000Z')

describe('newTrip', () => {
  it('starts at revision 1, stamped with the given time, with a null name when none is given', () => {
    expect(newTrip('t-1', { schemaVersion: CURRENT_SCHEMA_VERSION, destinations: [] }, NOW)).toEqual({
      schemaVersion: CURRENT_SCHEMA_VERSION,
      id: 't-1',
      name: null,
      revision: 1,
      updatedAt: '2026-12-11T09:00:00.000Z',
      destinations: [],
    })
  })

  it('refuses a document that breaks a document rule', () => {
    expect(() => newTrip('t-1', { schemaVersion: 2, destinations: [] }, NOW)).toThrow(InvalidTripError)
  })
})

describe('assertValidTripDocument', () => {
  it(`accepts schema version ${CURRENT_SCHEMA_VERSION} with up to ${MAX_DESTINATIONS} destinations`, () => {
    const destinations = Array.from({ length: MAX_DESTINATIONS }, (_, i) => destination(i))
    expect(() => assertValidTripDocument({ schemaVersion: CURRENT_SCHEMA_VERSION, destinations })).not.toThrow()
  })

  it('refuses any other schema version', () => {
    expect(() => assertValidTripDocument({ schemaVersion: 2, destinations: [] })).toThrow(
      new InvalidTripError('schemaVersion: only 1 is supported'),
    )
    expect(() => assertValidTripDocument({ schemaVersion: 0, destinations: [] })).toThrow(InvalidTripError)
  })

  it(`refuses more than ${MAX_DESTINATIONS} destinations`, () => {
    const destinations = Array.from({ length: MAX_DESTINATIONS + 1 }, (_, i) => destination(i))
    expect(() => assertValidTripDocument({ schemaVersion: CURRENT_SCHEMA_VERSION, destinations })).toThrow(
      new InvalidTripError(`destinations: at most ${MAX_DESTINATIONS} destinations`),
    )
  })
})

describe('assertCurrentRevision (the revision rule)', () => {
  it('lets a write that expects the stored revision go ahead', () => {
    expect(() => assertCurrentRevision({ revision: 3 }, 3)).not.toThrow()
  })

  it.each([2, 4])('refuses expected revision %i against stored 3, reporting the stored one', (expected) => {
    let thrown: unknown
    try {
      assertCurrentRevision({ revision: 3 }, expected)
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(StaleRevisionError)
    expect((thrown as StaleRevisionError).currentRevision).toBe(3)
  })
})

describe('summarize', () => {
  it('counts destinations, names the first three places and spans the earliest start to the latest end', () => {
    const summary = summarize({
      id: 't-1',
      name: 'Japan',
      updatedAt: '2026-12-11T09:00:00.000Z',
      destinations: [
        destination(1, { startDay: '2026-04-03', endDay: '2026-04-05' }),
        destination(2, { startDay: '2026-04-01', endDay: null }),
        destination(3, { startDay: null, endDay: '2026-04-10' }),
        destination(4),
      ],
    })
    expect(summary).toEqual({
      id: 't-1',
      name: 'Japan',
      destinationCount: 4,
      placeNames: ['Place 1', 'Place 2', 'Place 3'],
      startDay: '2026-04-01',
      endDay: '2026-04-10',
      updatedAt: '2026-12-11T09:00:00.000Z',
    })
  })

  it('gives null days for a trip without dates', () => {
    expect(summarize({ id: 't', name: null, updatedAt: 'x', destinations: [] })).toMatchObject({
      startDay: null,
      endDay: null,
      destinationCount: 0,
      placeNames: [],
    })
  })
})

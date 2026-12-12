/** The trip use cases over in-memory ports: no HTTP, no AWS. */
import { beforeEach, describe, expect, it } from 'vitest'
import { InvalidCursorError } from '../../../src/application/shared/Page.js'
import { createTripUseCases, type TripUseCases } from '../../../src/application/trips/TripUseCases.js'
import { NotFoundError } from '../../../src/domain/shared/errors.js'
import {
  DuplicateTripError,
  InvalidTripError,
  RevisionRequiredError,
  StaleRevisionError,
} from '../../../src/domain/trips/errors.js'
import { CURRENT_SCHEMA_VERSION, MAX_DESTINATIONS, type Destination } from '../../../src/domain/trips/Trip.js'
import { FixedClock, MemoryTripRepository, SequentialIds } from '../../helpers/fakePorts.js'

const USER = 'user-1'
const doc = (name: string | null = 'Trip', destinations: Destination[] = []) => ({
  schemaVersion: CURRENT_SCHEMA_VERSION,
  name,
  destinations,
})

let repo: MemoryTripRepository
let clock: FixedClock
let uc: TripUseCases
/** Each reschedule mark, with the repository calls made before it. */
let marks: { userIds: string[]; callsBefore: string[] }[]

beforeEach(() => {
  repo = new MemoryTripRepository()
  clock = new FixedClock()
  marks = []
  const reschedule = { mark: async (userIds: string[]) => void marks.push({ userIds, callsBefore: [...repo.calls] }) }
  uc = createTripUseCases({ trips: repo, clock, ids: new SequentialIds(), reschedule })
})

async function caught(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (err) {
    return err
  }
  throw new Error('expected a rejection')
}

describe('CreateTrip', () => {
  it('creates revision 1 with a generated id and the clock time', async () => {
    const trip = await uc.createTrip.execute({ userId: USER, input: doc('Japan') })
    expect(trip).toEqual({
      schemaVersion: 1,
      id: 'id-1',
      name: 'Japan',
      revision: 1,
      updatedAt: '2026-12-11T09:00:00.000Z',
      destinations: [],
    })
    expect(await repo.get(USER, 'id-1')).toEqual(trip)
  })

  it("keeps the client's id", async () => {
    const trip = await uc.createTrip.execute({ userId: USER, input: { ...doc(), id: 'client-id' } })
    expect(trip.id).toBe('client-id')
  })

  it('refuses a second trip with the same id', async () => {
    await uc.createTrip.execute({ userId: USER, input: { ...doc(), id: 'x' } })
    await expect(uc.createTrip.execute({ userId: USER, input: { ...doc(), id: 'x' } })).rejects.toThrow(
      DuplicateTripError,
    )
  })

  it('refuses a document over the limits without storing anything', async () => {
    const tooMany = Array.from({ length: MAX_DESTINATIONS + 1 }, () => ({}) as Destination)
    await expect(uc.createTrip.execute({ userId: USER, input: doc('x', tooMany) })).rejects.toThrow(InvalidTripError)
    await expect(uc.createTrip.execute({ userId: USER, input: { ...doc(), schemaVersion: 2 } })).rejects.toThrow(
      InvalidTripError,
    )
    expect(repo.calls).not.toContain('create')
  })
})

describe('GetTrip and DeleteTrip', () => {
  it('get returns the trip, or NotFoundError', async () => {
    const created = await uc.createTrip.execute({ userId: USER, input: doc() })
    expect(await uc.getTrip.execute({ userId: USER, tripId: created.id })).toEqual(created)
    await expect(uc.getTrip.execute({ userId: 'someone-else', tripId: created.id })).rejects.toThrow(NotFoundError)
  })

  it('delete removes the trip, and a second delete is NotFoundError', async () => {
    const created = await uc.createTrip.execute({ userId: USER, input: doc() })
    await uc.deleteTrip.execute({ userId: USER, tripId: created.id })
    await expect(uc.deleteTrip.execute({ userId: USER, tripId: created.id })).rejects.toThrow(NotFoundError)
  })
})

describe('ListTrips', () => {
  it('summarizes the trips the repository returns and passes the cursor through', async () => {
    for (const name of ['A', 'B', 'C']) await uc.createTrip.execute({ userId: USER, input: doc(name) })
    const first = await uc.listTrips.execute({ userId: USER, limit: 2 })
    expect(first.items.map((t) => [t.name, t.destinationCount])).toEqual([
      ['A', 0],
      ['B', 0],
    ])
    expect(first.items[0]).not.toHaveProperty('destinations')
    expect(first.nextCursor).not.toBeNull()
    const second = await uc.listTrips.execute({ userId: USER, limit: 2, cursor: first.nextCursor! })
    expect(second.items.map((t) => t.name)).toEqual(['C'])
    expect(second.nextCursor).toBeNull()
  })

  it('lets InvalidCursorError from the repository through', async () => {
    await expect(uc.listTrips.execute({ userId: USER, limit: 2, cursor: 'nope' })).rejects.toThrow(InvalidCursorError)
  })
})

describe('ReplaceTrip', () => {
  it('replaces the document, bumps the revision and stamps the clock time', async () => {
    const created = await uc.createTrip.execute({ userId: USER, input: doc('Old') })
    clock.advance(60_000)
    const trip = await uc.replaceTrip.execute({
      userId: USER,
      tripId: created.id,
      expectedRevision: 1,
      input: doc('New'),
    })
    expect(trip).toMatchObject({ id: created.id, name: 'New', revision: 2, updatedAt: '2026-12-11T09:01:00.000Z' })
  })

  it('needs an expected revision, and checks nothing else first', async () => {
    const created = await uc.createTrip.execute({ userId: USER, input: doc() })
    repo.calls.length = 0
    const err = caught(
      uc.replaceTrip.execute({ userId: USER, tripId: created.id, expectedRevision: undefined, input: doc() }),
    )
    expect(await err).toBeInstanceOf(RevisionRequiredError)
    expect(repo.calls).toEqual([])
  })

  it('decides a stale revision itself, from the stored one, without attempting the write', async () => {
    const created = await uc.createTrip.execute({ userId: USER, input: doc() })
    await uc.renameTrip.execute({ userId: USER, tripId: created.id, name: 'r2' })
    repo.calls.length = 0
    const err = await caught(
      uc.replaceTrip.execute({ userId: USER, tripId: created.id, expectedRevision: 1, input: doc('lost') }),
    )
    expect(err).toBeInstanceOf(StaleRevisionError)
    expect((err as StaleRevisionError).currentRevision).toBe(2)
    expect(repo.calls).toEqual(['getLatest'])
  })

  it('maps a write that lost the race (the repository guard) to the same StaleRevisionError', async () => {
    const created = await uc.createTrip.execute({ userId: USER, input: doc() })
    repo.beforeWrite = () => {
      repo.beforeWrite = undefined
      const key = `${USER}/${created.id}`
      repo.trips.set(key, { ...repo.trips.get(key)!, revision: 5 })
    }
    const err = await caught(
      uc.replaceTrip.execute({ userId: USER, tripId: created.id, expectedRevision: 1, input: doc() }),
    )
    expect(err).toBeInstanceOf(StaleRevisionError)
    expect((err as StaleRevisionError).currentRevision).toBe(5)
  })

  it('is NotFoundError for a missing trip, and NotFoundError when it is deleted mid-write', async () => {
    await expect(
      uc.replaceTrip.execute({ userId: USER, tripId: 'missing', expectedRevision: 1, input: doc() }),
    ).rejects.toThrow(NotFoundError)

    const created = await uc.createTrip.execute({ userId: USER, input: doc() })
    repo.beforeWrite = () => void repo.trips.clear()
    await expect(
      uc.replaceTrip.execute({ userId: USER, tripId: created.id, expectedRevision: 1, input: doc() }),
    ).rejects.toThrow(NotFoundError)
  })

  it('refuses a document over the limits before reading anything', async () => {
    const err = await caught(
      uc.replaceTrip.execute({ userId: USER, tripId: 'x', expectedRevision: 1, input: { ...doc(), schemaVersion: 9 } }),
    )
    expect(err).toBeInstanceOf(InvalidTripError)
    expect(repo.calls).toEqual([])
  })
})

describe('RenameTrip', () => {
  it('renames without an expected revision, and without reading first', async () => {
    const created = await uc.createTrip.execute({ userId: USER, input: doc('Old') })
    repo.calls.length = 0
    const trip = await uc.renameTrip.execute({ userId: USER, tripId: created.id, name: 'New' })
    expect(trip).toMatchObject({ name: 'New', revision: 2 })
    expect(repo.calls).toEqual(['rename'])
  })

  it('applies the revision rule when given an expected revision', async () => {
    const created = await uc.createTrip.execute({ userId: USER, input: doc() })
    expect(
      await uc.renameTrip.execute({ userId: USER, tripId: created.id, name: 'a', expectedRevision: 1 }),
    ).toMatchObject({ revision: 2 })
    const err = await caught(
      uc.renameTrip.execute({ userId: USER, tripId: created.id, name: 'b', expectedRevision: 1 }),
    )
    expect(err).toBeInstanceOf(StaleRevisionError)
    expect((err as StaleRevisionError).currentRevision).toBe(2)
  })

  it('is NotFoundError for a missing trip, with or without an expected revision', async () => {
    await expect(uc.renameTrip.execute({ userId: USER, tripId: 'missing', name: 'x' })).rejects.toThrow(NotFoundError)
    await expect(
      uc.renameTrip.execute({ userId: USER, tripId: 'missing', name: 'x', expectedRevision: 1 }),
    ).rejects.toThrow(NotFoundError)
  })
})

describe('reminder rescheduling', () => {
  it('marks the user before each write and again after it', async () => {
    // Before: a crash after the write still reschedules. After: a tick that read the old data between the first
    // mark and the write cannot clear the reschedule this write needs.
    const created = await uc.createTrip.execute({ userId: USER, input: doc() })
    await uc.replaceTrip.execute({ userId: USER, tripId: created.id, expectedRevision: 1, input: doc('B') })
    await uc.renameTrip.execute({ userId: USER, tripId: created.id, name: 'C' })
    await uc.deleteTrip.execute({ userId: USER, tripId: created.id })
    expect(marks.every((m) => m.userIds.length === 1 && m.userIds[0] === USER)).toBe(true)
    expect(marks.map((m) => m.callsBefore.at(-1))).toEqual([
      undefined,
      'create',
      'getLatest',
      'replace',
      'replace',
      'rename',
      'rename',
      'remove',
    ])
  })

  it('answers with the written trip even when the mark after the write fails', async () => {
    let calls = 0
    const reschedule = {
      mark: async () => {
        if (++calls % 2 === 0) throw new Error('throttled')
      },
    }
    const flaky = createTripUseCases({ trips: repo, clock, ids: new SequentialIds(), reschedule })
    const trip = await flaky.createTrip.execute({ userId: USER, input: doc('A') })
    await expect(flaky.renameTrip.execute({ userId: USER, tripId: trip.id, name: 'B' })).resolves.toMatchObject({
      name: 'B',
    })
    await expect(flaky.deleteTrip.execute({ userId: USER, tripId: trip.id })).resolves.toBeUndefined()
  })

  it('marks no one for a request refused before the write', async () => {
    await caught(uc.createTrip.execute({ userId: USER, input: { ...doc(), schemaVersion: 99 } }))
    await caught(uc.replaceTrip.execute({ userId: USER, tripId: 'x', expectedRevision: undefined, input: doc() }))
    await caught(uc.replaceTrip.execute({ userId: USER, tripId: 'missing', expectedRevision: 1, input: doc() }))
    expect(marks).toEqual([])
  })
})

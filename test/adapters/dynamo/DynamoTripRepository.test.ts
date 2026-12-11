import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoTripRepository } from '../../../src/adapters/dynamo/DynamoTripRepository.js'
import { randomUUID } from 'node:crypto'
import { CURRENT_SCHEMA_VERSION, newTrip } from '../../../src/domain/trips/Trip.js'
import { encodeCursor } from '../../../src/adapters/dynamo/cursor.js'
import { InvalidCursorError } from '../../../src/application/shared/Page.js'
import { StaleRevisionError } from '../../../src/domain/trips/errors.js'
import { FakeDynamo } from '../../helpers/fakeDynamo.js'

const TABLE = 'imontour-test'
const USER = 'user-1'

let db: FakeDynamo
let repo: DynamoTripRepository

function useRepo(options?: ConstructorParameters<typeof FakeDynamo>[0]) {
  db = new FakeDynamo(options)
  repo = new DynamoTripRepository(db.client, TABLE)
}

async function seed(count: number, userId = USER) {
  const ids: string[] = []
  for (let n = 1; n <= count; n++) {
    const trip = newTrip(
      randomUUID(),
      { schemaVersion: CURRENT_SCHEMA_VERSION, name: `Trip ${n}`, destinations: [] },
      new Date(),
    )
    await repo.create(userId, trip)
    ids.push(trip.id)
  }
  return ids
}

async function readAllPages(limit: number) {
  const pages: string[][] = []
  const cursors: (string | null)[] = []
  let cursor: string | undefined
  do {
    const page = await repo.list(USER, { limit, cursor })
    pages.push(page.items.map((t) => t.id))
    cursors.push(page.nextCursor)
    cursor = page.nextCursor ?? undefined
  } while (cursor && pages.length < 20)
  return { pages, cursors }
}

beforeEach(() => {
  db = new FakeDynamo()
  repo = new DynamoTripRepository(db.client, TABLE)
})

describe('DynamoTripRepository.list paging', () => {
  it('returns 5 trips as pages of 2, 2 and 1, every id exactly once, with no cursor after the last', async () => {
    const ids = await seed(5)
    const { pages, cursors } = await readAllPages(2)

    expect(pages.map((p) => p.length)).toEqual([2, 2, 1])
    expect(pages.flat().sort()).toEqual([...ids].sort())
    expect(cursors[0]).not.toBeNull()
    expect(cursors[1]).not.toBeNull()
    expect(cursors[2]).toBeNull()
  })

  it('gives no cursor when the trips fit exactly in the last page', async () => {
    const ids = await seed(4)
    const { pages, cursors } = await readAllPages(2)

    expect(pages.map((p) => p.length)).toEqual([2, 2])
    expect(pages.flat().sort()).toEqual([...ids].sort())
    expect(cursors).toEqual([expect.any(String), null])
  })

  it('returns one page and no cursor when everything fits', async () => {
    await seed(3)
    const page = await repo.list(USER, { limit: 10 })
    expect(page.items).toHaveLength(3)
    expect(page.nextCursor).toBeNull()
  })

  it("does not list another user's trips", async () => {
    await seed(2, 'someone-else')
    const ids = await seed(3)
    const { pages } = await readAllPages(2)
    expect(pages.flat().sort()).toEqual([...ids].sort())
  })

  it('works with limit 1', async () => {
    const ids = await seed(3)
    const { pages, cursors } = await readAllPages(1)

    expect(pages.map((p) => p.length)).toEqual([1, 1, 1])
    expect(pages.flat().sort()).toEqual([...ids].sort())
    expect(cursors).toEqual([expect.any(String), expect.any(String), null])
  })

  it('still returns a cursor when DynamoDB cuts a read short (1 MB cap) and later pages finish the list', async () => {
    useRepo({ maxItemsPerRead: 2 })
    const ids = await seed(5)

    // Asks for 11 but the read stops at 2: a short page, yet more trips remain.
    const first = await repo.list(USER, { limit: 10 })
    expect(first.items).toHaveLength(2)
    expect(first.nextCursor).not.toBeNull()

    const { pages, cursors } = await readAllPages(10)
    expect(pages.map((p) => p.length)).toEqual([2, 2, 1])
    expect(pages.flat().sort()).toEqual([...ids].sort())
    expect(cursors[2]).toBeNull()
  })

  it('accepts an old-format cursor holding just {pk, sk}', async () => {
    const ids = await seed(3)
    const all = db.all().sort((a, b) => a.sk.localeCompare(b.sk))
    const cursor = Buffer.from(JSON.stringify({ pk: all[0]!.pk, sk: all[0]!.sk }), 'utf8').toString('base64url')

    const page = await repo.list(USER, { limit: 10, cursor })
    expect(page.items.map((t) => t.id).sort()).toEqual([all[1]!.tripId, all[2]!.tripId].sort())
    expect(page.items.map((t) => t.id)).not.toContain(all[0]!.tripId)
    expect(ids).toHaveLength(3)
  })

  it('resumes from LastEvaluatedKey when a read returns no items but is not finished', async () => {
    const key = { pk: `USER#${USER}`, sk: 'TRIP#abc' }
    const stub = { send: async () => ({ Items: [], LastEvaluatedKey: key }) }
    const stubRepo = new DynamoTripRepository(stub as never, TABLE)

    const page = await stubRepo.list(USER, { limit: 5 })
    expect(page.items).toEqual([])
    expect(page.nextCursor).toBe(encodeCursor(key))
  })
})

describe('DynamoTripRepository cursor and reads', () => {
  it.each(['', 'not-base64-json', Buffer.from('[1]').toString('base64url')])(
    'throws InvalidCursorError for a cursor it did not issue (%j), without reading the table',
    async (cursor) => {
      await expect(repo.list(USER, { limit: 5, cursor })).rejects.toThrow(InvalidCursorError)
      expect(db.sent).toEqual([])
    },
  )

  it('reads with ConsistentRead only for getLatest', async () => {
    const [id] = await seed(1)
    db.sent.length = 0
    expect(await repo.get(USER, id!)).toMatchObject({ id })
    expect(await repo.getLatest(USER, id!)).toMatchObject({ id })
    expect(db.sent.map((c) => c.input.ConsistentRead)).toEqual([undefined, true])
  })

  it('returns whole trips from list; the use case summarizes them', async () => {
    await seed(1)
    const page = await repo.list(USER, { limit: 5 })
    expect(page.items[0]).toMatchObject({ schemaVersion: 1, revision: 1, destinations: [] })
  })
})

describe('DynamoTripRepository race guard', () => {
  /** A client whose UpdateCommand always fails its condition, and whose GetCommand returns revision 7. */
  function racingClient() {
    const gets: Record<string, unknown>[] = []
    const client = {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        if (command.constructor.name === 'UpdateCommand') {
          throw Object.assign(new Error('condition'), { name: 'ConditionalCheckFailedException' })
        }
        if (command.constructor.name === 'GetCommand') {
          gets.push(command.input)
          return {
            Item: {
              pk: `USER#${USER}`,
              sk: 'TRIP#t-1',
              tripId: 't-1',
              userId: USER,
              schemaVersion: 1,
              name: null,
              revision: 7,
              destinations: [],
              updatedAt: '2026-12-11T09:00:00.000Z',
              createdAt: '2026-12-11T09:00:00.000Z',
            },
          }
        }
        throw new Error(`unexpected ${command.constructor.name}`)
      },
    }
    return { repo: new DynamoTripRepository(client as never, TABLE), gets }
  }

  async function staleFrom(p: Promise<unknown>): Promise<StaleRevisionError> {
    try {
      await p
    } catch (err) {
      if (err instanceof StaleRevisionError) return err
      throw err
    }
    throw new Error('expected StaleRevisionError')
  }

  it('re-reads with ConsistentRead after a failed conditional replace, reporting that revision', async () => {
    const { repo: racing, gets } = racingClient()
    const err = await staleFrom(
      racing.replace(USER, 't-1', 3, { schemaVersion: 1, name: 'x', destinations: [] }, new Date()),
    )
    expect(err.currentRevision).toBe(7)
    expect(gets).toEqual([expect.objectContaining({ ConsistentRead: true })])
  })

  it('re-reads with ConsistentRead after a failed conditional rename', async () => {
    const { repo: racing, gets } = racingClient()
    const err = await staleFrom(racing.rename(USER, 't-1', 'x', new Date(), 3))
    expect(err.currentRevision).toBe(7)
    expect(gets).toEqual([expect.objectContaining({ ConsistentRead: true })])
  })
})

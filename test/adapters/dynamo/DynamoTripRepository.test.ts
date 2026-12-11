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

  it.each([
    ['one holding just {pk, sk}, as before lsi1', { pk: `USER#${USER}`, sk: 'TRIP#a' }],
    ['one for another user', { pk: 'USER#other', sk: 'TRIP#a', lsi1sk: 'TRIP#2026-01-01T00:00:00.000Z#a' }],
    [
      'one whose lsi1sk names another trip',
      { pk: `USER#${USER}`, sk: 'TRIP#a', lsi1sk: 'TRIP#2026-01-01T00:00:00.000Z#b' },
    ],
    ['one pointing outside the trips', { pk: `USER#${USER}`, sk: 'PROFILE', lsi1sk: 'FOLLOWER#x' }],
  ])('rejects %s, without reading the table', async (_name, key) => {
    await expect(repo.list(USER, { limit: 5, cursor: encodeCursor(key) })).rejects.toThrow(InvalidCursorError)
    expect(db.sent).toEqual([])
  })

  it('resumes from LastEvaluatedKey when a read returns no items but is not finished', async () => {
    const key = { pk: `USER#${USER}`, sk: 'TRIP#abc', lsi1sk: 'TRIP#2026-01-01T00:00:00.000Z#abc' }
    const stub = { send: async () => ({ Items: [], LastEvaluatedKey: key }) }
    const stubRepo = new DynamoTripRepository(stub as never, TABLE)

    const page = await stubRepo.list(USER, { limit: 5 })
    expect(page.items).toEqual([])
    expect(page.nextCursor).toBe(encodeCursor(key))
  })
})

const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n))
const input = (name: string) => ({ schemaVersion: CURRENT_SCHEMA_VERSION, name, destinations: [] })

/** Creates trips "t0".."t<count-1>" with updatedAt one second apart, t0 the oldest. Returns their ids oldest first. */
async function seedTimed(count: number) {
  const ids: string[] = []
  for (let n = 0; n < count; n++) {
    const trip = newTrip(`t${n}`, input(`Trip ${n}`), at(n))
    await repo.create(USER, trip)
    ids.push(trip.id)
  }
  return ids
}

describe('DynamoTripRepository newest first (lsi1)', () => {
  it('writes lsi1sk = TRIP#<updatedAt ISO ms UTC>#<id> on create, replace and rename', async () => {
    await seedTimed(1)
    const sk = () => db.get({ pk: `USER#${USER}`, sk: 'TRIP#t0' })!.lsi1sk
    expect(sk()).toBe('TRIP#2026-01-01T00:00:00.000Z#t0')
    await repo.replace(USER, 't0', 1, input('b'), at(10))
    expect(sk()).toBe('TRIP#2026-01-01T00:00:10.000Z#t0')
    await repo.rename(USER, 't0', 'c', new Date(Date.UTC(2026, 0, 1, 0, 0, 20, 5)))
    expect(sk()).toBe('TRIP#2026-01-01T00:00:20.005Z#t0')
  })

  it('lists newest first across pages, not in id order', async () => {
    await seedTimed(5)
    const { pages } = await readAllPages(2)
    expect(pages).toEqual([['t4', 't3'], ['t2', 't1'], ['t0']])
  })

  it('puts an old trip first on page 1 once it is replaced or renamed', async () => {
    await seedTimed(5)
    await repo.replace(USER, 't0', 1, input('edited'), at(100))
    expect((await repo.list(USER, { limit: 2 })).items.map((t) => t.id)).toEqual(['t0', 't4'])
    await repo.rename(USER, 't1', 'renamed', at(200))
    expect((await repo.list(USER, { limit: 2 })).items.map((t) => t.id)).toEqual(['t1', 't0'])
  })

  it('returns every trip exactly once, newest first, even when trips are updated between pages', async () => {
    await seedTimed(6) // t5 newest
    const first = await repo.list(USER, { limit: 2 })
    expect(first.items.map((t) => t.id)).toEqual(['t5', 't4'])
    // Between pages: an unseen trip (t0) and an already-seen one (t5) are updated, so both jump to the front.
    await repo.rename(USER, 't0', 'bumped', at(100))
    await repo.rename(USER, 't5', 'bumped', at(101))
    const rest: string[] = []
    let cursor = first.nextCursor
    while (cursor) {
      const page = await repo.list(USER, { limit: 2, cursor })
      rest.push(...page.items.map((t) => t.id))
      cursor = page.nextCursor
    }
    // The cursor resumes after t4 in index order: nothing is repeated or lost among the rest. t0, bumped to the
    // front, was before the cursor, so it is not seen in this walk (a fresh list shows it first); t5 is not repeated.
    expect(rest).toEqual(['t3', 't2', 't1'])
    expect(new Set([...first.items.map((t) => t.id), ...rest]).size).toBe(5)
    expect((await repo.list(USER, { limit: 10 })).items.map((t) => t.id)).toEqual(['t5', 't0', 't4', 't3', 't2', 't1'])
  })

  it('returns summaries in page order, with their own data', async () => {
    await seedTimed(3)
    const page = await repo.list(USER, { limit: 3 })
    expect(page.items.map((t) => [t.id, t.name])).toEqual([
      ['t2', 'Trip 2'],
      ['t1', 'Trip 1'],
      ['t0', 'Trip 0'],
    ])
  })

  it('reads the index once, then the page with one BatchGetItem of the page keys only', async () => {
    await seedTimed(5)
    db.sent.length = 0
    await repo.list(USER, { limit: 2 })
    expect(db.sent.map((c) => c.name)).toEqual(['QueryCommand', 'BatchGetCommand'])
    expect(db.sent[0]!.input).toMatchObject({ IndexName: 'lsi1', ScanIndexForward: false, Limit: 3 })
    const keys = (db.sent[1]!.input.RequestItems as Record<string, { Keys: unknown[] }>)[TABLE]!.Keys
    expect(keys).toEqual([
      { pk: `USER#${USER}`, sk: 'TRIP#t4' },
      { pk: `USER#${USER}`, sk: 'TRIP#t3' },
    ])
  })

  it('skips a trip deleted between the index read and the batch read, keeping the order of the rest', async () => {
    await seedTimed(4)
    const inner = db.client
    const racing = {
      send: async (command: { constructor: { name: string } }) => {
        if (command.constructor.name === 'BatchGetCommand') db.items.delete('USER#user-1\u0000TRIP#t2')
        return inner.send(command as never)
      },
    }
    const page = await new DynamoTripRepository(racing as never, TABLE).list(USER, { limit: 4 })
    expect(page.items.map((t) => t.id)).toEqual(['t3', 't1', 't0'])
    expect(page.nextCursor).toBeNull()
  })

  it('retries UnprocessedKeys and still returns the whole page in order', async () => {
    useRepo({ maxBatchGetKeys: 1 })
    await seedTimed(4)
    const page = await repo.list(USER, { limit: 4 })
    expect(page.items.map((t) => t.id)).toEqual(['t3', 't2', 't1', 't0'])
    expect(db.sent.filter((c) => c.name === 'BatchGetCommand')).toHaveLength(4)
  })

  it('fails instead of returning a short page when keys stay unprocessed', async () => {
    const key = { pk: `USER#${USER}`, sk: 'TRIP#t1' }
    const stuck = {
      send: async (command: { constructor: { name: string } }) =>
        command.constructor.name === 'QueryCommand'
          ? { Items: [{ ...key, lsi1sk: 'TRIP#2026-01-01T00:00:00.000Z#t1' }] }
          : { Responses: {}, UnprocessedKeys: { [TABLE]: { Keys: [key] } } },
    }
    await expect(new DynamoTripRepository(stuck as never, TABLE).list(USER, { limit: 5 })).rejects.toThrow(
      /unprocessed/,
    )
  }, 10000)

  it('fetches a page of 100 with a single BatchGetItem', async () => {
    await seedTimed(101)
    db.sent.length = 0
    const page = await repo.list(USER, { limit: 100 })
    expect(page.items).toHaveLength(100)
    expect(page.nextCursor).not.toBeNull()
    expect(db.sent.filter((c) => c.name === 'BatchGetCommand')).toHaveLength(1)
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

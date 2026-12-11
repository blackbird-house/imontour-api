import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoTripRepository } from '../../src/infrastructure/dynamo/DynamoTripRepository.js'
import { FakeDynamo } from '../helpers/fakeDynamo.js'

const TABLE = 'imontour-test'
const USER = 'user-1'

let db: FakeDynamo
let repo: DynamoTripRepository

async function seed(count: number, userId = USER) {
  const ids: string[] = []
  for (let n = 1; n <= count; n++) {
    const trip = await repo.create(userId, { schemaVersion: 1, name: `Trip ${n}`, destinations: [] } as never)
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
})

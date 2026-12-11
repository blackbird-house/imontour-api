import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoUsedTokenStore } from '../../src/infrastructure/dynamo/DynamoUsedTokenStore.js'
import { FakeDynamo } from '../helpers/fakeDynamo.js'

const TABLE = 'imontour-test'
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0)
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

let db: FakeDynamo
let store: DynamoUsedTokenStore

beforeEach(() => {
  db = new FakeDynamo()
  store = new DynamoUsedTokenStore(db.client, TABLE, () => NOW)
})

describe('DynamoUsedTokenStore', () => {
  it('claims a token the first time and stores only its hash, expiring after 15 minutes', async () => {
    await expect(store.claim('header.payload.sig')).resolves.toBe(true)
    expect(db.all()).toEqual([
      { pk: `USEDTOKEN#${sha('header.payload.sig')}`, sk: 'USED', expiresAt: NOW / 1000 + 15 * 60 },
    ])
    expect(JSON.stringify(db.all())).not.toContain('payload')
  })

  it('refuses the same token a second time', async () => {
    await store.claim('t1')
    await expect(store.claim('t1')).resolves.toBe(false)
  })

  it('treats different tokens independently', async () => {
    await store.claim('t1')
    await expect(store.claim('t2')).resolves.toBe(true)
  })

  it('lets only one of two concurrent claims win', async () => {
    const results = await Promise.all([store.claim('t1'), store.claim('t1')])
    expect(results.sort()).toEqual([false, true])
  })

  it('lets other DynamoDB errors through', async () => {
    const failing = { send: async () => Promise.reject(new Error('throttled')) }
    const s = new DynamoUsedTokenStore(failing as never, TABLE, () => NOW)
    await expect(s.claim('t1')).rejects.toThrow('throttled')
  })
})

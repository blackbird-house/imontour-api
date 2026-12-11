import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import { DynamoUsedTokenStore } from '../../../src/adapters/dynamo/DynamoUsedTokenStore.js'
import { FakeDynamo } from '../../helpers/fakeDynamo.js'

const TABLE = 'imontour-test'
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0)
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
// A 256-byte (RS256, 2048-bit) signature: its base64url ends in a character with 2 unused bits.
const TOKEN = `eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.${Buffer.alloc(256, 7).toString('base64url')}`
const sigHash = (token: string) =>
  createHash('sha256')
    .update(Buffer.from(token.split('.')[2]!, 'base64url'))
    .digest('hex')
const OTHER = `eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4In0.${Buffer.alloc(256, 8).toString('base64url')}`
const flipLastBits = (token: string) => token.slice(0, -1) + ALPHABET[ALPHABET.indexOf(token.at(-1)!) ^ 1]

let db: FakeDynamo
let store: DynamoUsedTokenStore

beforeEach(() => {
  db = new FakeDynamo()
  store = new DynamoUsedTokenStore(db.client, TABLE, () => NOW)
})

describe('DynamoUsedTokenStore', () => {
  it('claims a token the first time and stores only the hash of its signature, expiring after 15 minutes', async () => {
    await expect(store.claim(TOKEN)).resolves.toBe(true)
    expect(db.all()).toEqual([{ pk: `USEDTOKEN#${sigHash(TOKEN)}`, sk: 'USED', expiresAt: NOW / 1000 + 15 * 60 }])
    expect(JSON.stringify(db.all())).not.toContain(TOKEN.split('.')[1])
  })

  // jose accepts these re-encodings of the same signature (checked 2026-12-11), so they must count as the same token.
  it.each([
    ['flipped unused bits in the last signature character', flipLastBits(TOKEN)],
    ['base64 padding after the signature', `${TOKEN}==`],
  ])('refuses a re-encoded copy: %s', async (_name, variant) => {
    expect(variant).not.toBe(TOKEN)
    await store.claim(TOKEN)
    await expect(store.claim(variant)).resolves.toBe(false)
  })

  it('refuses the same token a second time', async () => {
    await store.claim(TOKEN)
    await expect(store.claim(TOKEN)).resolves.toBe(false)
  })

  it('treats different tokens independently', async () => {
    await store.claim(TOKEN)
    await expect(store.claim(OTHER)).resolves.toBe(true)
  })

  it('lets only one of two concurrent claims win', async () => {
    const results = await Promise.all([store.claim(TOKEN), store.claim(TOKEN)])
    expect(results.sort()).toEqual([false, true])
  })

  it('refuses to fingerprint something that is not a JWS', async () => {
    await expect(store.claim('not-a-token')).rejects.toThrow('not a JWS')
    expect(db.all()).toEqual([])
  })

  it('lets other DynamoDB errors through', async () => {
    const failing = { send: async () => Promise.reject(new Error('throttled')) }
    const s = new DynamoUsedTokenStore(failing as never, TABLE, () => NOW)
    await expect(s.claim(TOKEN)).rejects.toThrow('throttled')
  })
})

/**
 * The public routes of SystemFunction, GET /v1/health and GET /v1/config, through the Lambda handler. Ported from
 * the Phase 1 Hono route tests. The config document is now bundled into the function (StaticRemoteConfigSource),
 * so "file missing", "file unparsable" and "ETag follows file edits" no longer exist; a failing source is still a
 * JSON 500.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StaticRemoteConfigSource } from '../../../../src/adapters/config/StaticRemoteConfigSource.js'
import { buildOpenApiDocument } from '../../../../src/openapi.js'
import { createMemoryHandlers } from '../../../helpers/memoryHandlers.js'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('GET /v1/health', () => {
  it('answers 200 {status:ok} without a token and is never cached', async () => {
    const t = createMemoryHandlers({ health: { ping: async () => {} } })
    const res = await t.call('/v1/health')
    expect(res.status).toBe(200)
    expect(res.json()).toEqual({ status: 'ok' })
    expect(res.header('cache-control')).toBe('no-store')
    expect(res.header('content-type')).toBe('application/json')
  })

  it('answers 503 {status:unavailable} when the database fails, without leaking the reason', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = createMemoryHandlers({ health: { ping: () => Promise.reject(new Error('password for db.secret')) } })
    const res = await t.call('/v1/health')
    expect(res.status).toBe(503)
    expect(res.body).toBe('{"status":"unavailable"}')
    expect(res.header('cache-control')).toBe('no-store')
    expect(spy).toHaveBeenCalledExactlyOnceWith('health check failed:', 'password for db.secret')
  })

  it('answers 503 when the database does not answer in time', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.useFakeTimers()
    const t = createMemoryHandlers({ health: { ping: () => new Promise(() => {}) } })
    const pending = t.call('/v1/health')
    await vi.advanceTimersByTimeAsync(3000)
    expect((await pending).status).toBe(503)
  })

  it('is documented as a public endpoint', () => {
    expect((buildOpenApiDocument() as Json).paths['/v1/health'].get.security).toEqual([])
  })
})

describe('request id', () => {
  it('is set on every response, including errors and 404s', async () => {
    const t = createMemoryHandlers({ remoteConfig: new StaticRemoteConfigSource({}) })
    for (const path of ['/v1/config', '/v1/trips', '/v1/nope']) {
      const res = await t.call(path, { requestId: `id ${path}` })
      expect(res.header('x-request-id'), path).toBe(`id ${path}`)
    }
  })

  it('is quoted in the log line of an unexpected 500', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const t = createMemoryHandlers({ remoteConfig: { get: () => Promise.reject(new Error('boom')) } })
    const res = await t.call('/v1/config', { requestId: 'abc-123' })
    expect(res.status).toBe(500)
    expect(res.json()).toEqual({ error: { code: 'internal', message: 'Internal server error' } })
    expect(res.header('x-request-id')).toBe('abc-123')
    expect(spy.mock.calls[0]?.[0]).toBe('request abc-123:')
  })
})

describe('GET /v1/config', () => {
  const doc = { schemaVersion: 1, flags: {} }
  const handlersFor = (document: unknown) =>
    createMemoryHandlers({ remoteConfig: new StaticRemoteConfigSource(document) })

  it('serves the document with an ETag and no token', async () => {
    const res = await handlersFor(doc).call('/v1/config')
    expect(res.status).toBe(200)
    expect(res.json()).toEqual(doc)
    expect(res.header('etag')).toMatch(/^"[0-9a-f]{16}"$/)
    expect(res.header('cache-control')).toBe('no-cache')
  })

  it('sends the version as a strong ETag', async () => {
    const t = createMemoryHandlers({ remoteConfig: { get: async () => ({ body: { a: 1 }, version: 'abc123' }) } })
    const res = await t.call('/v1/config')
    expect(res.header('etag')).toBe('"abc123"')
    expect(res.json()).toEqual({ a: 1 })
  })

  it('answers 304 with an empty body when If-None-Match matches', async () => {
    const t = handlersFor(doc)
    const etag = (await t.call('/v1/config')).header('etag')!
    const res = await t.call('/v1/config', { headers: { 'If-None-Match': etag } })
    expect(res.status).toBe(304)
    expect(res.body).toBeUndefined()
    expect(res.header('etag')).toBe(etag)
    expect(res.header('cache-control')).toBe('no-cache')
  })

  it('accepts weak, list and wildcard If-None-Match forms', async () => {
    const t = handlersFor(doc)
    const etag = (await t.call('/v1/config')).header('etag')!
    for (const value of [`W/${etag}`, `"other", ${etag}`, `W/"x",W/${etag}`, '*']) {
      const res = await t.call('/v1/config', { headers: { 'If-None-Match': value } })
      expect(res.status, value).toBe(304)
    }
    expect((await t.call('/v1/config', { headers: { 'If-None-Match': '"nope"' } })).status).toBe(200)
  })

  it('gives a different document a different ETag', async () => {
    const first = (await handlersFor(doc).call('/v1/config')).header('etag')
    const second = (await handlersFor({ schemaVersion: 2, flags: {} }).call('/v1/config')).header('etag')
    expect(second).not.toBe(first)
  })

  it('serves the document as is, without validating it', async () => {
    const valid = { minimumSupportedVersion: '1.2.0', flags: { x: { value: true, rolloutPercent: 50 } } }
    expect((await handlersFor(valid).call('/v1/config')).json()).toEqual(valid)
    const odd = { schemaVersion: 'nope', flags: 7, extra: [1] }
    const res = await handlersFor(odd).call('/v1/config')
    expect(res.status).toBe(200)
    expect(res.json()).toEqual(odd)
  })

  it('stays public while /v1/trips still requires a token', async () => {
    const t = handlersFor(doc)
    expect((await t.call('/v1/config')).status).toBe(200)
    expect((await t.call('/v1/trips')).status).toBe(401)
  })

  it('is documented as a public endpoint', () => {
    const op = (buildOpenApiDocument() as Json).paths['/v1/config'].get
    // An empty list, not a missing key: explicitly public, so no default security applies.
    expect(op.security).toEqual([])
  })
})

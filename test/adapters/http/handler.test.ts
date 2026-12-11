import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MAX_BODY_BYTES, parseJsonBody } from '../../../src/adapters/http/body.js'
import { header } from '../../../src/adapters/http/event.js'
import { defineRoutes, limitBody } from '../../../src/adapters/http/handler.js'
import { json, noContent } from '../../../src/adapters/http/response.js'
import { NotFoundError } from '../../../src/domain/shared/errors.js'
import { StaleRevisionError } from '../../../src/domain/trips/errors.js'
import { fakeEvent, jsonEvent, parseBody } from './fixtures.js'

afterEach(() => vi.restoreAllMocks())

const handler = defineRoutes({
  'GET /v1/ping': async (_event, ctx) => json(200, { pong: true, requestId: ctx.requestId }),
  'PATCH /v1/me': async (event) => json(200, parseJsonBody(event, z.object({ displayName: z.string() }))),
  'GET /v1/trips/{id}': async () => {
    throw new NotFoundError()
  },
  'PUT /v1/trips/{id}': async () => {
    throw new StaleRevisionError(3)
  },
  'DELETE /v1/trips/{id}': async () => noContent({ etag: '"1"' }),
  'GET /v1/boom': async () => {
    throw new Error('boom')
  },
})

describe('defineRoutes', () => {
  it('dispatches on routeKey', async () => {
    const res = await handler(fakeEvent({ routeKey: 'GET /v1/ping' }))
    expect(res.statusCode).toBe(200)
    expect(parseBody(res)).toEqual({ pong: true, requestId: 'req-123' })
    expect(res.headers?.['content-type']).toBe('application/json')
  })

  it('answers an unknown routeKey with the JSON 404', async () => {
    for (const routeKey of ['GET /v1/nope', '$default', 'POST /v1/ping']) {
      const res = await handler(fakeEvent({ routeKey }))
      expect(res.statusCode).toBe(404)
      expect(parseBody(res)).toEqual({ error: { code: 'not_found', message: 'Not found' } })
    }
  })

  it('echoes requestContext.requestId as x-request-id on every response', async () => {
    const ok = await handler(fakeEvent({ routeKey: 'GET /v1/ping', requestId: 'abc-1' }))
    const missing = await handler(fakeEvent({ routeKey: 'GET /v1/nope', requestId: 'abc-2' }))
    const empty = await handler(fakeEvent({ routeKey: 'DELETE /v1/trips/{id}', requestId: 'abc-3' }))
    expect(ok.headers?.['x-request-id']).toBe('abc-1')
    expect(missing.headers?.['x-request-id']).toBe('abc-2')
    expect(empty.headers?.['x-request-id']).toBe('abc-3')
    expect(empty.headers?.etag).toBe('"1"')
    expect(empty.statusCode).toBe(204)
  })

  it('maps thrown domain errors to their status codes', async () => {
    const notFound = await handler(fakeEvent({ routeKey: 'GET /v1/trips/{id}' }))
    const stale = await handler(fakeEvent({ routeKey: 'PUT /v1/trips/{id}' }))
    expect(notFound.statusCode).toBe(404)
    expect(stale.statusCode).toBe(412)
    expect(parseBody(stale)).toMatchObject({ currentRevision: 3 })
  })

  it('maps body errors: 400 malformed, 415 content type, 413 too large, 422 naming the field', async () => {
    const malformed = await handler(jsonEvent('PATCH /v1/me', '{bad'))
    const plain = await handler(fakeEvent({ routeKey: 'PATCH /v1/me', headers: { 'content-type': 'text/plain' } }))
    const tooBig = await handler(jsonEvent('PATCH /v1/me', { displayName: 'x'.repeat(MAX_BODY_BYTES) }))
    const invalid = await handler(jsonEvent('PATCH /v1/me', { displayName: 5 }))
    expect([malformed.statusCode, plain.statusCode, tooBig.statusCode, invalid.statusCode]).toEqual([
      400, 415, 413, 422,
    ])
    expect(parseBody(invalid)).toEqual({
      error: { code: 'unprocessable', message: 'displayName: Invalid input: expected string, received number' },
    })
    expect(invalid.headers?.['x-request-id']).toBe('req-123')
  })

  it('leaves the body limit to the routes: one without limitBody still runs with a large body', async () => {
    const res = await handler(fakeEvent({ routeKey: 'GET /v1/ping', body: 'x'.repeat(MAX_BODY_BYTES + 1) }))
    expect(res.statusCode).toBe(200)
  })

  it('answers an unexpected error with 500 and the request id', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await handler(fakeEvent({ routeKey: 'GET /v1/boom', requestId: 'r-500' }))
    expect(res.statusCode).toBe(500)
    expect(res.headers?.['x-request-id']).toBe('r-500')
  })

  it('rejects a malformed route key when the table is defined', () => {
    expect(() => defineRoutes({ 'get /v1/x': async () => noContent() })).toThrow(/route key/)
    expect(() => defineRoutes({ 'GET v1/x': async () => noContent() })).toThrow(/route key/)
  })
})

describe('header', () => {
  it('reads headers case-insensitively', () => {
    const event = fakeEvent({ headers: { 'If-Match': '"3"' } })
    expect(header(event, 'if-match')).toBe('"3"')
    expect(header(event, 'IF-MATCH')).toBe('"3"')
    expect(header(event, 'etag')).toBeUndefined()
  })
})

describe('limitBody', () => {
  const ran: string[] = []
  const limited = defineRoutes({
    'POST /v1/a': limitBody(async () => {
      ran.push('a')
      return noContent()
    }),
    'POST /v1/small': limitBody(async () => {
      ran.push('small')
      return noContent()
    }, 4),
  })

  it('answers 413 payload_too_large before the route runs', async () => {
    const res = await limited(fakeEvent({ routeKey: 'POST /v1/a', body: 'x'.repeat(MAX_BODY_BYTES + 1) }))
    expect(res.statusCode).toBe(413)
    expect(parseBody(res)).toEqual({ error: { code: 'payload_too_large', message: 'Payload too large' } })
    expect(ran).toEqual([])
  })

  it('lets a body of exactly the limit through, and takes a custom limit', async () => {
    expect((await limited(fakeEvent({ routeKey: 'POST /v1/a', body: 'x'.repeat(MAX_BODY_BYTES) }))).statusCode).toBe(
      204,
    )
    expect((await limited(fakeEvent({ routeKey: 'POST /v1/small', body: '12345' }))).statusCode).toBe(413)
    expect((await limited(fakeEvent({ routeKey: 'POST /v1/small', body: '1234' }))).statusCode).toBe(204)
    expect(ran).toEqual(['a', 'small'])
  })
})

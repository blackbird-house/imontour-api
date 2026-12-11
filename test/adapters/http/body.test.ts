import { describe, expect, it } from 'vitest'
import { z, ZodError } from 'zod'
import { MAX_BODY_BYTES, parseJsonBody, parseParams, parseQuery, readJson } from '../../../src/adapters/http/body.js'
import { HttpError } from '../../../src/adapters/http/errors.js'
import { NotFoundError } from '../../../src/domain/shared/errors.js'
import { MAX_BODY_BYTES as APP_MAX_BODY_BYTES } from '../../../src/adapters/hono/App.js'
import { fakeEvent, jsonEvent } from './fixtures.js'

function caught(fn: () => unknown): unknown {
  try {
    fn()
  } catch (err) {
    return err
  }
  throw new Error('expected a throw')
}

describe('readJson', () => {
  it('parses a JSON body', () => {
    expect(readJson(jsonEvent('POST /v1/x', { a: 1 }))).toEqual({ a: 1 })
  })

  it('accepts a charset parameter and +json media types', () => {
    const withCharset = fakeEvent({ headers: { 'content-type': 'application/json; charset=utf-8' }, body: '{"a":1}' })
    const vendor = fakeEvent({ headers: { 'Content-Type': 'application/merge-patch+json' }, body: '{"a":2}' })
    expect(readJson(withCharset)).toEqual({ a: 1 })
    expect(readJson(vendor)).toEqual({ a: 2 })
  })

  it('decodes a base64-encoded body', () => {
    const event = fakeEvent({
      headers: { 'content-type': 'application/json' },
      body: Buffer.from('{"a":3}').toString('base64'),
      isBase64Encoded: true,
    })
    expect(readJson(event)).toEqual({ a: 3 })
  })

  it('answers malformed JSON with 400 bad_request', () => {
    const err = caught(() => readJson(jsonEvent('POST /v1/x', '{bad')))
    expect(err).toBeInstanceOf(HttpError)
    expect(err).toMatchObject({ status: 400, code: 'bad_request', message: 'Malformed JSON in request body' })
  })

  it('reads no Content-Type and no body as {}, as the Hono app does', () => {
    expect(readJson(fakeEvent())).toEqual({})
    expect(readJson(fakeEvent({ body: '' }))).toEqual({})
  })

  it('answers an empty body with a non-JSON content type with 415', () => {
    expect(caught(() => readJson(fakeEvent({ headers: { 'content-type': 'text/plain' } })))).toMatchObject({
      status: 415,
    })
  })

  it('answers an empty JSON body with 400', () => {
    expect(caught(() => readJson(jsonEvent('POST /v1/x', '')))).toMatchObject({ status: 400 })
  })

  it.each([
    ['text/plain', { 'content-type': 'text/plain' }],
    ['no content type', {}],
    ['form', { 'content-type': 'application/x-www-form-urlencoded' }],
  ])('answers %s with 415 unsupported_media_type', (_name, headers) => {
    const err = caught(() => readJson(fakeEvent({ headers, body: '{}' })))
    expect(err).toMatchObject({ status: 415, code: 'unsupported_media_type', message: 'Unsupported Media Type' })
  })

  it('answers a body over 1 MB with 413 payload_too_large, before checking the content type', () => {
    const big = 'x'.repeat(MAX_BODY_BYTES + 1)
    expect(caught(() => readJson(jsonEvent('POST /v1/x', big)))).toMatchObject({
      status: 413,
      code: 'payload_too_large',
      message: 'Payload too large',
    })
    expect(caught(() => readJson(fakeEvent({ headers: { 'content-type': 'text/plain' }, body: big })))).toMatchObject({
      status: 413,
    })
  })

  it('counts bytes, not characters', () => {
    const multiByte = JSON.stringify({ s: 'é'.repeat(MAX_BODY_BYTES / 2) }) // 2 bytes each
    expect(caught(() => readJson(jsonEvent('POST /v1/x', multiByte)))).toMatchObject({ status: 413 })
  })

  it('measures a base64-encoded body by its decoded size', () => {
    const encode = (n: number) =>
      fakeEvent({
        headers: { 'content-type': 'application/json' },
        body: Buffer.from(`"${'x'.repeat(n - 2)}"`).toString('base64'),
        isBase64Encoded: true,
      })
    for (const n of [MAX_BODY_BYTES - 1, MAX_BODY_BYTES]) expect(() => readJson(encode(n))).not.toThrow()
    expect(caught(() => readJson(encode(MAX_BODY_BYTES + 1)))).toMatchObject({ status: 413 })
  })

  it('accepts a body of exactly 1 MB', () => {
    const body = JSON.stringify({ s: '' })
    const padded = body.slice(0, -2) + 'x'.repeat(MAX_BODY_BYTES - body.length) + '"}'
    expect(Buffer.byteLength(padded)).toBe(MAX_BODY_BYTES)
    expect(() => readJson(jsonEvent('POST /v1/x', padded))).not.toThrow()
  })

  it('is the same limit the Hono app uses', () => {
    expect(APP_MAX_BODY_BYTES).toBe(MAX_BODY_BYTES)
    expect(MAX_BODY_BYTES).toBe(1024 * 1024)
  })
})

describe('parseJsonBody', () => {
  const schema = z.object({ displayName: z.string(), nested: z.object({ n: z.number() }).optional() })

  it('returns the parsed value', () => {
    expect(parseJsonBody(jsonEvent('PATCH /v1/me', { displayName: 'A' }), schema)).toEqual({ displayName: 'A' })
  })

  it('throws the ZodError, which maps to 422 naming the field', () => {
    const err = caught(() => parseJsonBody(jsonEvent('PATCH /v1/me', { displayName: 5 }), schema))
    expect(err).toBeInstanceOf(ZodError)
  })
})

describe('parseQuery', () => {
  const schema = z.object({ limit: z.coerce.number().int().optional() })

  it('parses the query string', () => {
    expect(parseQuery(fakeEvent({ queryStringParameters: { limit: '5' } }), schema)).toEqual({ limit: 5 })
    expect(parseQuery(fakeEvent(), schema)).toEqual({})
  })

  it('answers an invalid query with 400 naming the parameter, like the Hono validation hook', () => {
    const err = caught(() => parseQuery(fakeEvent({ queryStringParameters: { limit: 'abc' } }), schema))
    expect(err).toMatchObject({
      status: 400,
      code: 'bad_request',
      message: 'limit: Invalid input: expected number, received NaN',
    })
  })
})

describe('parseParams', () => {
  const schema = z.object({ id: z.uuid() })

  it('parses path parameters', () => {
    const id = '7d1e2b0e-4b5c-4a8e-9f00-0a1b2c3d4e5f'
    expect(parseParams(fakeEvent({ pathParameters: { id } }), schema)).toEqual({ id })
  })

  it('answers an invalid path parameter with NotFoundError (404), like the Hono validation hook', () => {
    expect(caught(() => parseParams(fakeEvent({ pathParameters: { id: 'nope' } }), schema))).toBeInstanceOf(
      NotFoundError,
    )
  })
})

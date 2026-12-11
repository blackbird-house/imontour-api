import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  badGateway,
  badRequest,
  conflict,
  HttpError,
  payloadTooLarge,
  toErrorResponse,
  unprocessable,
  unsupportedMediaType,
} from '../../../src/adapters/http/errors.js'
import { ServiceUnavailableError, UnauthorizedError } from '../../../src/application/ports/IdentityVerifier.js'
import { InvalidCursorError } from '../../../src/application/shared/Page.js'
import { NotFoundError } from '../../../src/domain/shared/errors.js'
import {
  DuplicateTripError,
  InvalidTripError,
  RevisionRequiredError,
  StaleRevisionError,
} from '../../../src/domain/trips/errors.js'
import { parseBody } from './fixtures.js'

afterEach(() => vi.restoreAllMocks())

function zodError(input: unknown, schema: z.ZodType): unknown {
  const r = schema.safeParse(input)
  if (r.success) throw new Error('expected a zod failure')
  return r.error
}

describe('toErrorResponse', () => {
  it.each([
    ['NotFoundError', new NotFoundError(), 404, { error: { code: 'not_found', message: 'Not found' } }],
    [
      'DuplicateTripError',
      new DuplicateTripError(),
      409,
      { error: { code: 'conflict', message: 'A trip with this id already exists' } },
    ],
    [
      'StaleRevisionError',
      new StaleRevisionError(7),
      412,
      { error: { code: 'precondition_failed', message: 'Precondition failed' }, currentRevision: 7 },
    ],
    [
      'RevisionRequiredError',
      new RevisionRequiredError(),
      428,
      { error: { code: 'precondition_required', message: 'If-Match header is required' } },
    ],
    [
      'InvalidTripError',
      new InvalidTripError('destinations: at most 200 destinations'),
      422,
      { error: { code: 'unprocessable', message: 'destinations: at most 200 destinations' } },
    ],
    [
      'InvalidCursorError',
      new InvalidCursorError(),
      400,
      { error: { code: 'bad_request', message: 'cursor: invalid cursor' } },
    ],
    [
      'UnauthorizedError',
      new UnauthorizedError(),
      401,
      { error: { code: 'unauthorized', message: 'Invalid or missing token' } },
    ],
    [
      'ServiceUnavailableError',
      new ServiceUnavailableError(),
      503,
      { error: { code: 'service_unavailable', message: 'Authentication service unavailable' } },
    ],
  ])('maps %s to its status code and body', (_name, err, status, body) => {
    const res = toErrorResponse(err, 'req-1')
    expect(res.statusCode).toBe(status)
    expect(parseBody(res)).toEqual(body)
    expect(res.headers?.['content-type']).toBe('application/json')
  })

  it.each([
    [badRequest('x: bad'), 400, 'bad_request', 'x: bad'],
    [conflict('taken'), 409, 'conflict', 'taken'],
    [payloadTooLarge(), 413, 'payload_too_large', 'Payload too large'],
    [unsupportedMediaType(), 415, 'unsupported_media_type', 'Unsupported Media Type'],
    [unprocessable('nope'), 422, 'unprocessable', 'nope'],
    [badGateway('upstream'), 502, 'bad_gateway', 'upstream'],
  ])('maps HttpError %#', (err, status, code, message) => {
    const res = toErrorResponse(err, 'req-1')
    expect(res.statusCode).toBe(status)
    expect(parseBody(res)).toEqual({ error: { code, message } })
  })

  it('spreads HttpError extras next to the error, as the Phase 1 handler did', () => {
    const res = toErrorResponse(new HttpError(409, 'conflict', 'taken', { currentRevision: 2 }), 'req-1')
    expect(parseBody(res)).toEqual({ currentRevision: 2, error: { code: 'conflict', message: 'taken' } })
  })

  it('maps a ZodError to 422 unprocessable naming the field', () => {
    const err = zodError({ displayName: 5 }, z.object({ displayName: z.string() }))
    const res = toErrorResponse(err, 'req-1')
    expect(res.statusCode).toBe(422)
    expect(parseBody(res)).toEqual({
      error: { code: 'unprocessable', message: 'displayName: Invalid input: expected string, received number' },
    })
  })

  it('names a nested field with a dotted path', () => {
    const err = zodError({ a: { b: 'x' } }, z.object({ a: z.object({ b: z.number() }) }))
    expect(parseBody(toErrorResponse(err, 'r'))).toMatchObject({ error: { message: expect.stringMatching(/^a\.b: /) } })
  })

  it('names the body when the whole body is wrong', () => {
    const err = zodError(null, z.object({ a: z.string() }))
    expect(parseBody(toErrorResponse(err, 'r'))).toMatchObject({ error: { message: expect.stringMatching(/^body: /) } })
  })

  it('answers anything else with 500 internal and logs it with the request id, without leaking the message', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = toErrorResponse(new Error('db password is hunter2'), 'req-9')
    expect(res.statusCode).toBe(500)
    expect(parseBody(res)).toEqual({ error: { code: 'internal', message: 'Internal server error' } })
    expect(log).toHaveBeenCalledWith('request req-9:', expect.any(Error))
  })
})

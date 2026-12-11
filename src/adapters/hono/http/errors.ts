/**
 * HTTP error helpers and the global error handler.
 * Translates domain and application errors to HTTP responses (same bodies as ../../http/errors.ts).
 * Part of the temporary Hono adapter; the domain and application never import this.
 */

import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { ZodError } from 'zod'
import { InvalidCursorError } from '../../../application/shared/Page.js'
import { NotFoundError } from '../../../domain/shared/errors.js'
import {
  DuplicateTripError,
  InvalidTripError,
  RevisionRequiredError,
  StaleRevisionError,
} from '../../../domain/trips/errors.js'
import { ServiceUnavailableError, UnauthorizedError } from '../../../application/ports/IdentityVerifier.js'

export class HttpApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'HttpApiError'
  }
}

export const badRequest = (msg: string) => new HttpApiError(400, 'bad_request', msg)
export const conflict = (msg: string) => new HttpApiError(409, 'conflict', msg)
export const payloadTooLarge = () => new HttpApiError(413, 'payload_too_large', 'Payload too large')
export const unprocessable = (msg: string) => new HttpApiError(422, 'unprocessable', msg)
export const badGateway = (msg: string) => new HttpApiError(502, 'bad_gateway', msg)
export const pushUnavailable = () =>
  new HttpApiError(503, 'push_unavailable', 'Push notifications are not configured on this server')

/** Strong ETag for a trip revision, e.g. `"3"`. */
export function formatEtag(revision: number): string {
  return `"${revision}"`
}

/**
 * Parses If-Match → revision number, 'missing', or 'invalid'.
 * Accepts `"3"`, `3`, `W/"3"` (CDNs weaken ETags on compression).
 */
export function parseIfMatch(header: string | undefined): number | 'missing' | 'invalid' {
  if (header === undefined) return 'missing'
  const m = /^(?:(?:W\/)?"(\d+)"|(\d+))$/.exec(header.trim())
  const digits = m?.[1] ?? m?.[2]
  if (!digits) return 'invalid'
  const n = Number(digits)
  return Number.isSafeInteger(n) && n >= 1 ? n : 'invalid'
}

const HTTP_EXCEPTION_CODES: Record<number, string> = {
  400: 'bad_request',
  404: 'not_found',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
}

export function errorHandler(err: Error, c: Context): Response {
  // Application-layer HTTP errors.
  if (err instanceof HttpApiError) {
    return c.json({ ...err.extra, error: { code: err.code, message: err.message } }, err.status as 400)
  }

  // Auth errors.
  if (err instanceof UnauthorizedError) {
    return c.json({ error: { code: 'unauthorized', message: err.message } }, 401)
  }
  if (err instanceof ServiceUnavailableError) {
    return c.json({ error: { code: 'service_unavailable', message: err.message } }, 503)
  }

  // Domain errors translated to HTTP.
  if (err instanceof NotFoundError) {
    return c.json({ error: { code: 'not_found', message: 'Not found' } }, 404)
  }
  if (err instanceof DuplicateTripError) {
    return c.json({ error: { code: 'conflict', message: 'A trip with this id already exists' } }, 409)
  }
  if (err instanceof StaleRevisionError) {
    return c.json(
      { error: { code: 'precondition_failed', message: 'Precondition failed' }, currentRevision: err.currentRevision },
      412,
    )
  }
  if (err instanceof RevisionRequiredError) {
    return c.json({ error: { code: 'precondition_required', message: 'If-Match header is required' } }, 428)
  }
  if (err instanceof InvalidTripError) {
    return c.json({ error: { code: 'unprocessable', message: err.message } }, 422)
  }
  if (err instanceof InvalidCursorError) {
    return c.json({ error: { code: 'bad_request', message: 'cursor: invalid cursor' } }, 400)
  }

  // Hono / Zod.
  if (err instanceof HTTPException) {
    const code = HTTP_EXCEPTION_CODES[err.status] ?? 'http_error'
    return c.json({ error: { code, message: err.message || 'Request failed' } }, err.status)
  }
  if (err instanceof ZodError) {
    const issue = err.issues[0]
    const path = issue && issue.path.length > 0 ? issue.path.join('.') : 'body'
    return c.json({ error: { code: 'unprocessable', message: `${path}: ${issue?.message ?? 'invalid'}` } }, 422)
  }

  console.error(`request ${c.get('requestId') ?? '-'}:`, err)
  return c.json({ error: { code: 'internal', message: 'Internal server error' } }, 500)
}

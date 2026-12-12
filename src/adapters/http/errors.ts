/**
 * HTTP errors and the mapping from thrown errors to responses.
 * The JSON bodies are the ones the Phase 1 app's error handler sent (the contract in openapi.yaml):
 * `{ ...extra, error: { code, message } }`.
 */

import { ZodError } from 'zod'
import { ServiceUnavailableError, UnauthorizedError } from '../../application/ports/IdentityVerifier.js'
import { AnnouncementRateLimitedError } from '../../application/push/Announcements.js'
import { InvalidCursorError } from '../../application/shared/Page.js'
import { InvalidAnnouncementError } from '../../domain/push/Announcement.js'
import { NotFoundError } from '../../domain/shared/errors.js'
import {
  DuplicateTripError,
  InvalidTripError,
  RevisionRequiredError,
  StaleRevisionError,
} from '../../domain/trips/errors.js'
import { json, type HttpResponse } from './response.js'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

export const badRequest = (msg: string) => new HttpError(400, 'bad_request', msg)
export const conflict = (msg: string) => new HttpError(409, 'conflict', msg)
export const payloadTooLarge = () => new HttpError(413, 'payload_too_large', 'Payload too large')
export const unsupportedMediaType = () => new HttpError(415, 'unsupported_media_type', 'Unsupported Media Type')
export const unprocessable = (msg: string) => new HttpError(422, 'unprocessable', msg)
export const badGateway = (msg: string) => new HttpError(502, 'bad_gateway', msg)
export const pushUnavailable = () =>
  new HttpError(503, 'push_unavailable', 'Push notifications are not configured on this server')

const errorBody = (code: string, message: string) => ({ error: { code, message } })

/** The JSON 404 for an unknown route or a missing resource. */
export const notFoundResponse = (): HttpResponse => json(404, errorBody('not_found', 'Not found'))

/** The JSON 500 for a failure that is not the caller's fault (also used while the composition root cannot build). */
export const internalErrorResponse = (): HttpResponse => json(500, errorBody('internal', 'Internal server error'))

/** `path: message` for the first issue, `fallback: message` when the issue has no path. */
export function describeZodError(err: ZodError, fallback: string): string {
  const issue = err.issues[0]
  const path = issue && issue.path.length > 0 ? issue.path.join('.') : fallback
  return `${path}: ${issue?.message ?? 'invalid'}`
}

export function toErrorResponse(err: unknown, requestId: string): HttpResponse {
  if (err instanceof HttpError) {
    return json(err.status, { ...err.extra, ...errorBody(err.code, err.message) })
  }

  if (err instanceof UnauthorizedError) return json(401, errorBody('unauthorized', err.message))
  if (err instanceof ServiceUnavailableError) return json(503, errorBody('service_unavailable', err.message))

  if (err instanceof NotFoundError) return notFoundResponse()
  if (err instanceof DuplicateTripError) {
    return json(409, errorBody('conflict', 'A trip with this id already exists'))
  }
  if (err instanceof StaleRevisionError) {
    return json(412, {
      ...errorBody('precondition_failed', 'Precondition failed'),
      currentRevision: err.currentRevision,
    })
  }
  if (err instanceof RevisionRequiredError) {
    return json(428, errorBody('precondition_required', 'If-Match header is required'))
  }
  if (err instanceof InvalidAnnouncementError) return json(422, errorBody('unprocessable', err.message))
  if (err instanceof AnnouncementRateLimitedError) {
    return json(429, errorBody('rate_limited', err.message), { 'retry-after': String(err.retryAfterSeconds) })
  }
  if (err instanceof InvalidTripError) return json(422, errorBody('unprocessable', err.message))
  if (err instanceof InvalidCursorError) return json(400, errorBody('bad_request', 'cursor: invalid cursor'))

  if (err instanceof ZodError) return json(422, errorBody('unprocessable', describeZodError(err, 'body')))

  console.error(`request ${requestId}:`, err)
  return internalErrorResponse()
}

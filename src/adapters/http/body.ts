/**
 * Request body, header, query and path parameter parsing, with the Phase 1 app's error behaviour:
 * body over 1 MB → 413, not JSON → 415, malformed JSON → 400, invalid body → ZodError (422),
 * invalid query → 400 naming the parameter, invalid path parameter → 404.
 */

import type { z } from 'zod'
import { NotFoundError } from '../../domain/shared/errors.js'
import { badRequest, describeZodError, payloadTooLarge, unsupportedMediaType } from './errors.js'
import { header, type HttpEvent } from './event.js'

/** Largest request body accepted, in bytes (1 MiB). */
export const MAX_BODY_BYTES = 1024 * 1024

// Same media types the Phase 1 JSON validator accepts: application/json, application/*+json, with parameters.
const JSON_CONTENT_TYPE = /^application\/([a-z-.]+\+)?json(;\s*[a-zA-Z0-9-]+=([^;]+))*$/

/** The raw body as bytes, decoding base64 when API Gateway encoded it. */
export function bodyBytes(event: HttpEvent): Buffer {
  if (event.body === undefined || event.body === null) return Buffer.alloc(0)
  return event.isBase64Encoded ? Buffer.from(event.body, 'base64') : Buffer.from(event.body, 'utf8')
}

/** Byte size of the body, without decoding base64. */
export function bodySize(event: HttpEvent): number {
  if (!event.body) return 0
  if (!event.isBase64Encoded) return Buffer.byteLength(event.body, 'utf8')
  const padding = event.body.endsWith('==') ? 2 : event.body.endsWith('=') ? 1 : 0
  return Math.floor((event.body.length * 3) / 4) - padding
}

/** Throws 413 when the body is over `maxBytes` ({@link MAX_BODY_BYTES} by default). */
export function assertBodySize(event: HttpEvent, maxBytes = MAX_BODY_BYTES): void {
  if (bodySize(event) > maxBytes) throw payloadTooLarge()
}

/** The body parsed as JSON. Checks size, then content type, then syntax. */
export function readJson(event: HttpEvent): unknown {
  assertBodySize(event)
  const contentType = header(event, 'content-type')
  // As in the Phase 1 app: no Content-Type and no body validates as `{}` (POST creates an empty trip).
  if (!contentType && bodySize(event) === 0) return {}
  if (!contentType || !JSON_CONTENT_TYPE.test(contentType.trim())) throw unsupportedMediaType()
  try {
    return JSON.parse(bodyBytes(event).toString('utf8'))
  } catch {
    throw badRequest('Malformed JSON in request body')
  }
}

/** The JSON body validated by `schema`. A schema failure throws the ZodError, which maps to 422. */
export function parseJsonBody<S extends z.ZodType>(event: HttpEvent, schema: S): z.output<S> {
  const result = schema.safeParse(readJson(event))
  if (!result.success) throw result.error
  return result.data
}

/** The query string validated by `schema`. A failure is 400 naming the parameter. */
export function parseQuery<S extends z.ZodType>(event: HttpEvent, schema: S): z.output<S> {
  const result = schema.safeParse(event.queryStringParameters ?? {})
  if (!result.success) throw badRequest(describeZodError(result.error, 'query'))
  return result.data
}

/**
 * The request headers named by `schema`'s keys (read case-insensitively), validated by it. A failure is 400
 * naming the header, as the Phase 1 validation hook answered.
 */
export function parseHeaders<S extends z.ZodObject>(event: HttpEvent, schema: S): z.output<S> {
  const given = Object.keys(schema.shape).flatMap((name) => {
    const value = header(event, name)
    return value === undefined ? [] : [[name, value] as const]
  })
  const result = schema.safeParse(Object.fromEntries(given))
  if (!result.success) throw badRequest(describeZodError(result.error, 'header'))
  return result.data
}

/** The path parameters validated by `schema`. A failure is 404: a malformed id names nothing that exists. */
export function parseParams<S extends z.ZodType>(event: HttpEvent, schema: S): z.output<S> {
  const result = schema.safeParse(event.pathParameters ?? {})
  if (!result.success) throw new NotFoundError()
  return result.data
}

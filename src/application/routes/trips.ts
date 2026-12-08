/**
 * Trip HTTP routes. Delegates all business logic to TripService.
 * Knows about HTTP (Hono, schemas, ETag) but nothing about DynamoDB.
 */

import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi'
import { badRequest } from '../http/errors.js'
import { formatEtag, parseIfMatch } from '../http/errors.js'
import { decodeCursor } from '../../domain/shared/Cursor.js'
import type { AuthVariables } from '../middleware/auth.js'
import type { TripService } from '../../domain/trips/TripService.js'
import {
  createTripBodySchema,
  errorSchema,
  renameSchema,
  tripInputSchema,
  tripListSchema,
  tripSchema,
} from '../../schemas/trip.js'

export type TripsApp = OpenAPIHono<{ Variables: AuthVariables }>

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

const idParam = z.object({
  id: z.uuid().openapi({ param: { name: 'id', in: 'path' }, description: 'Trip id.', example: '9b2f4a7c-5d1e-4f8a-8c3b-0a1b2c3d4e5f' }),
})
const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT).openapi({ param: { name: 'limit', in: 'query' }, description: `Page size, 1-${MAX_LIMIT}.` }),
  cursor: z.string().optional().openapi({ param: { name: 'cursor', in: 'query' }, description: 'Opaque cursor from the previous page.' }),
})
const ifMatchHeader = z.object({
  'If-Match': z.string().optional().openapi({ param: { required: true }, description: 'Revision being replaced.' }),
})
const etagHeader = z.object({ ETag: z.string().openapi({ description: 'Quoted trip revision.', example: '"1"' }) })
const createdHeaders = etagHeader.extend({ Location: z.string() })
const errorResp = (d: string) => ({ description: d, content: { 'application/json': { schema: errorSchema } } })
const tripResp = (d: string) => ({ description: d, headers: etagHeader, content: { 'application/json': { schema: tripSchema } } })
const preconditionFailedSchema = errorSchema.extend({ currentRevision: z.number().int().min(1) }).openapi('PreconditionFailedError')
const common = { tags: ['Trips'], security: [{ bearerAuth: [] }] }
const stdErrors = {
  401: errorResp('Missing or invalid bearer token.'),
  500: errorResp('Unexpected server error.'),
  503: errorResp('Auth service unreachable. Retry; do not sign the user out.'),
}

export function registerTripRoutes(app: TripsApp, service: TripService): void {
  app.openapi(createRoute({ ...common, operationId: 'listTrips', method: 'get', path: '/v1/trips', summary: 'List trip summaries, newest first', request: { query: listQuery }, responses: { 200: { description: 'A page of trip summaries.', content: { 'application/json': { schema: tripListSchema } } }, 400: errorResp('Malformed cursor or query.'), ...stdErrors } }), async (c) => {
    const { limit, cursor: rawCursor } = c.req.valid('query')
    const cursor = rawCursor === undefined ? undefined : decodeCursor(rawCursor) !== null ? rawCursor : null
    if (cursor === null) throw badRequest('cursor: invalid cursor')
    const page = await service.list({ userId: c.get('userId'), limit, cursor: cursor ?? undefined })
    return c.json({ items: page.items, nextCursor: page.nextCursor ?? null }, 200)
  })

  app.openapi(createRoute({ ...common, operationId: 'createTrip', method: 'post', path: '/v1/trips', summary: 'Create a trip (empty or full)', request: { body: { required: true, description: 'The trip.', content: { 'application/json': { schema: createTripBodySchema } } } }, responses: { 201: { description: 'Created.', headers: createdHeaders, content: { 'application/json': { schema: tripSchema } } }, 400: errorResp('Malformed JSON.'), 409: errorResp('Trip id already exists.'), 413: errorResp('Body > 1 MB.'), 415: errorResp('Not application/json.'), 422: errorResp('Schema violation.'), ...stdErrors } }), async (c) => {
    const body = c.req.valid('json')
    const trip = await service.create({ userId: c.get('userId'), input: { ...body, destinations: body.destinations ?? [] } })
    return c.json(trip, 201, { ETag: formatEtag(trip.revision), Location: `/v1/trips/${trip.id}` })
  })

  app.openapi(createRoute({ ...common, operationId: 'getTrip', method: 'get', path: '/v1/trips/{id}', summary: 'Get a trip', request: { params: idParam }, responses: { 200: tripResp('The trip.'), 404: errorResp('Not found.'), ...stdErrors } }), async (c) => {
    const trip = await service.get({ userId: c.get('userId'), tripId: c.req.valid('param').id })
    return c.json(trip, 200, { ETag: formatEtag(trip.revision) })
  })

  app.openapi(createRoute({ ...common, operationId: 'replaceTrip', method: 'put', path: '/v1/trips/{id}', summary: 'Replace a trip (revision-checked)', request: { params: idParam, headers: ifMatchHeader, body: { required: true, description: 'Full trip.', content: { 'application/json': { schema: tripInputSchema } } } }, responses: { 200: tripResp('Replaced.'), 400: errorResp('Malformed request.'), 404: errorResp('Not found.'), 412: { description: 'Stale revision.', content: { 'application/json': { schema: preconditionFailedSchema } } }, 413: errorResp('Body > 1 MB.'), 415: errorResp('Not application/json.'), 422: errorResp('Schema violation.'), 428: errorResp('If-Match required.'), ...stdErrors } }), async (c) => {
    const ifMatchRaw = parseIfMatch(c.req.header('If-Match'))
    if (ifMatchRaw === 'invalid') throw badRequest('Malformed If-Match header')
    const trip = await service.replace({ userId: c.get('userId'), tripId: c.req.valid('param').id, ifMatch: ifMatchRaw === 'missing' ? undefined : ifMatchRaw, input: c.req.valid('json') })
    return c.json(trip, 200, { ETag: formatEtag(trip.revision) })
  })

  app.openapi(createRoute({ ...common, operationId: 'renameTrip', method: 'patch', path: '/v1/trips/{id}', summary: 'Rename a trip', request: { params: idParam, body: { required: true, description: 'New name.', content: { 'application/json': { schema: renameSchema } } } }, responses: { 200: tripResp('Renamed.'), 400: errorResp('Malformed request.'), 404: errorResp('Not found.'), 413: errorResp('Body > 1 MB.'), 415: errorResp('Not application/json.'), 422: errorResp('Schema violation.'), ...stdErrors } }), async (c) => {
    const ifMatchRaw = parseIfMatch(c.req.header('If-Match'))
    if (ifMatchRaw === 'invalid') throw badRequest('Malformed If-Match header')
    const trip = await service.rename({ userId: c.get('userId'), tripId: c.req.valid('param').id, name: c.req.valid('json').name, ifMatch: ifMatchRaw === 'missing' ? undefined : ifMatchRaw })
    return c.json(trip, 200, { ETag: formatEtag(trip.revision) })
  })

  app.openapi(createRoute({ ...common, operationId: 'deleteTrip', method: 'delete', path: '/v1/trips/{id}', summary: 'Delete a trip', request: { params: idParam }, responses: { 204: { description: 'Deleted.' }, 404: errorResp('Not found.'), ...stdErrors } }), async (c) => {
    await service.delete({ userId: c.get('userId'), tripId: c.req.valid('param').id })
    return c.body(null, 204)
  })
}

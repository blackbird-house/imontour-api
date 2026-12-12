/**
 * The HTTP contract: every operation the API serves, with its request and response schemas, as
 * @asteasolutions/zod-to-openapi route configs. `src/openapi.ts` registers them (in `OPERATIONS` order, which is
 * the order of `paths` in openapi.yaml) to build the published document, the Bruno collection is generated from
 * that document, and the Lambda routes (`../routes/`) validate requests with the same schemas.
 * `test/handlers/contract.test.ts` checks that template.yaml, this list and the handlers' route tables agree.
 *
 * The text here is what openapi.yaml publishes; keep it in step with the routes. Key order inside each config
 * matters: it is the key order of the generated operation.
 */

import type { RouteConfig } from '@asteasolutions/zod-to-openapi'
import { z } from './zod.js'
import { deviceInputSchema, deviceSchema, installIdParamSchema } from './device.js'
import { createTripBodySchema, errorSchema, renameSchema, tripInputSchema, tripListSchema, tripSchema } from './trip.js'
import { updateUserSchema, userSchema } from './user.js'

/** An operation of the API. Typed as given, so the literal method and path stay visible to callers. */
function defineOperation<const R extends RouteConfig>(route: R): R {
  return route
}

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: errorSchema } },
})

// ---------------------------------------------------------------------------
// GET /v1/config

/** Loose by design: the server never validates the document, clients fail open. */
export const remoteConfigSchema = z
  .looseObject({
    schemaVersion: z.number().optional(),
    minimumSupportedVersion: z.string().optional(),
    recommendedVersion: z.string().optional(),
    flags: z.record(z.string(), z.object({ value: z.unknown(), rolloutPercent: z.number().optional() })).optional(),
  })
  .openapi('RemoteConfig', {
    description:
      'Served verbatim from the config file and never validated server-side. Missing or ' +
      'malformed fields mean "no constraint"; clients fail open.',
  })

export const cacheHeaders = z.object({
  ETag: z.string().openapi({ description: 'Quoted content hash of the config.', example: '"3f2a9c1d5e7b8a40"' }),
  'Cache-Control': z
    .string()
    .openapi({ description: 'Always `no-cache`: revalidate with `If-None-Match`.', example: 'no-cache' }),
})

export const getConfig = defineOperation({
  operationId: 'getConfig',
  method: 'get',
  path: '/v1/config',
  tags: ['Config'],
  // Explicitly public: an empty list overrides any default security, and tells generators and linters it is intentional.
  security: [],
  summary: 'Remote config (public)',
  description: 'No authentication. Clients revalidate with `If-None-Match`.',
  request: {
    headers: z.object({
      'If-None-Match': z.string().optional().openapi({ description: 'Previously seen ETag.' }),
    }),
  },
  responses: {
    200: {
      description: 'The remote config document.',
      headers: cacheHeaders,
      content: { 'application/json': { schema: remoteConfigSchema } },
    },
    304: { description: 'Not modified; the ETag is unchanged.', headers: cacheHeaders },
    500: {
      description: 'Config file missing or unparsable.',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

// ---------------------------------------------------------------------------
// GET /v1/health

export const healthSchema = z
  .object({ status: z.enum(['ok', 'unavailable']) })
  .openapi('Health', { description: 'Deliberately minimal: no versions, hosts or error details.' })

export const noStore = z.object({
  'Cache-Control': z.string().openapi({ description: 'Always `no-store`.', example: 'no-store' }),
})

export const getHealth = defineOperation({
  operationId: 'getHealth',
  method: 'get',
  path: '/v1/health',
  tags: ['Health'],
  security: [],
  summary: 'Health check (public)',
  description:
    'No authentication. Runs a trivial query against the database, so it is meant for uptime monitors ' +
    '(and as a cheap smoke test), not for clients to call on every launch.',
  responses: {
    200: {
      description: 'The API and its database are reachable.',
      headers: noStore,
      content: { 'application/json': { schema: healthSchema } },
    },
    503: {
      description: 'The database did not answer in time or failed.',
      headers: noStore,
      content: { 'application/json': { schema: healthSchema } },
    },
    500: {
      description: 'Unexpected server error.',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

// ---------------------------------------------------------------------------
// /v1/trips

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100

// ---------------------------------------------------------------------------
// Request / response schemas

export const idParams = z.object({
  id: z.uuid().openapi({
    param: { name: 'id', in: 'path' },
    description: 'Trip id. A value that is not a UUID is treated as a missing trip (404).',
    example: '9b2f4a7c-5d1e-4f8a-8c3b-0a1b2c3d4e5f',
  }),
})

export const listQuery = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_LIMIT)
    .default(DEFAULT_LIMIT)
    .openapi({
      param: { name: 'limit', in: 'query' },
      description: `Page size, 1-${MAX_LIMIT}.`,
      example: DEFAULT_LIMIT,
    }),
  cursor: z
    .string()
    .optional()
    .openapi({ param: { name: 'cursor', in: 'query' }, description: 'Opaque `nextCursor` from the previous page.' }),
})

export const ifMatchRequired = z.object({
  'If-Match': z
    .string()
    .optional()
    // Optional to the validator, so a missing header reaches the handler and
    // answers 428 instead of a 400; documented as required, which it is.
    .openapi({
      param: { required: true },
      description: 'Revision being replaced: `"3"` or `3`. Required; missing is 428.',
      example: '"3"',
    }),
})

export const preconditionFailedSchema = errorSchema
  .extend({ currentRevision: z.number().int().min(1) })
  .openapi('PreconditionFailedError')

export const etagHeader = z.object({
  ETag: z.string().openapi({ description: 'Quoted trip revision.', example: '"1"' }),
})

export const createdHeaders = etagHeader.extend({
  Location: z
    .string()
    .openapi({ description: 'URL of the created trip.', example: '/v1/trips/9b2f4a7c-5d1e-4f8a-8c3b-0a1b2c3d4e5f' }),
})

const jsonBody = <T extends z.ZodType>(schema: T, description: string) => ({
  required: true,
  description,
  content: { 'application/json': { schema } },
})

const tripResponse = (description: string) => ({
  description,
  headers: etagHeader,
  content: { 'application/json': { schema: tripSchema } },
})

const tripErrors = {
  badRequest: errorResponse('Malformed JSON, header, query parameter or cursor.'),
  unauthorized: errorResponse('Missing or invalid bearer token.'),
  notFound: errorResponse('No such trip for this user (also for a non-UUID id).'),
  conflict: errorResponse('A trip with this id already exists for this user.'),
  preconditionFailed: {
    description: 'If-Match does not match the current revision.',
    content: { 'application/json': { schema: preconditionFailedSchema } },
  },
  payloadTooLarge: errorResponse('Request body larger than 1 MB.'),
  unsupportedMediaType: errorResponse('Request body is not application/json.'),
  unprocessable: errorResponse('Body is valid JSON but violates the schema.'),
  preconditionRequired: errorResponse('If-Match header is required.'),
  internal: errorResponse('Unexpected server error.'),
  serviceUnavailable: errorResponse(
    'The token could not be checked because the auth key service is unreachable. Retry later; do not sign the user out.',
  ),
}

const tripCommon = { tags: ['Trips'], security: [{ bearerAuth: [] }] }

// ---------------------------------------------------------------------------
// Routes

export const listTrips = defineOperation({
  ...tripCommon,
  operationId: 'listTrips',
  method: 'get',
  path: '/v1/trips',
  summary: 'List trip summaries, newest first',
  request: { query: listQuery },
  responses: {
    200: { description: 'A page of trip summaries.', content: { 'application/json': { schema: tripListSchema } } },
    400: tripErrors.badRequest,
    401: tripErrors.unauthorized,
    500: tripErrors.internal,
    503: tripErrors.serviceUnavailable,
  },
})

export const createTrip = defineOperation({
  ...tripCommon,
  operationId: 'createTrip',
  method: 'post',
  path: '/v1/trips',
  summary: 'Create a trip (empty or full)',
  request: { body: jsonBody(createTripBodySchema, 'The trip; `{}` or no body creates an empty unnamed trip.') },
  responses: {
    201: {
      description: 'Created.',
      headers: createdHeaders,
      content: { 'application/json': { schema: tripSchema } },
    },
    400: tripErrors.badRequest,
    401: tripErrors.unauthorized,
    409: tripErrors.conflict,
    413: tripErrors.payloadTooLarge,
    415: tripErrors.unsupportedMediaType,
    422: tripErrors.unprocessable,
    500: tripErrors.internal,
    503: tripErrors.serviceUnavailable,
  },
})

export const getTrip = defineOperation({
  ...tripCommon,
  operationId: 'getTrip',
  method: 'get',
  path: '/v1/trips/{id}',
  summary: 'Get a trip',
  request: { params: idParams },
  responses: {
    200: tripResponse('The trip.'),
    401: tripErrors.unauthorized,
    404: tripErrors.notFound,
    500: tripErrors.internal,
    503: tripErrors.serviceUnavailable,
  },
})

export const replaceTrip = defineOperation({
  ...tripCommon,
  operationId: 'replaceTrip',
  method: 'put',
  path: '/v1/trips/{id}',
  summary: 'Replace a trip (revision-checked)',
  description:
    'Replaces the whole trip document. The `If-Match` header is required; a missing one yields 428. ' +
    'A stale revision yields 412 with `currentRevision`.',
  request: {
    params: idParams,
    headers: ifMatchRequired,
    body: jsonBody(tripInputSchema, 'The whole trip. `id`, `revision` and `updatedAt` in the body are ignored.'),
  },
  responses: {
    200: tripResponse('Replaced; the new revision.'),
    400: tripErrors.badRequest,
    401: tripErrors.unauthorized,
    404: tripErrors.notFound,
    412: tripErrors.preconditionFailed,
    413: tripErrors.payloadTooLarge,
    415: tripErrors.unsupportedMediaType,
    422: tripErrors.unprocessable,
    428: tripErrors.preconditionRequired,
    500: tripErrors.internal,
    503: tripErrors.serviceUnavailable,
  },
})

export const renameTrip = defineOperation({
  ...tripCommon,
  operationId: 'renameTrip',
  method: 'patch',
  path: '/v1/trips/{id}',
  summary: 'Rename a trip',
  description:
    'Changes only the name, unconditionally (last write wins), and bumps the revision. ' +
    'Use `PUT` with `If-Match` for a change that must not overwrite a newer revision.',
  request: {
    params: idParams,
    body: jsonBody(renameSchema, 'The new name (string or null).'),
  },
  responses: {
    200: tripResponse('Renamed; the full trip with its new revision.'),
    400: tripErrors.badRequest,
    401: tripErrors.unauthorized,
    404: tripErrors.notFound,
    413: tripErrors.payloadTooLarge,
    415: tripErrors.unsupportedMediaType,
    422: tripErrors.unprocessable,
    500: tripErrors.internal,
    503: tripErrors.serviceUnavailable,
  },
})

export const deleteTrip = defineOperation({
  ...tripCommon,
  operationId: 'deleteTrip',
  method: 'delete',
  path: '/v1/trips/{id}',
  summary: 'Delete a trip',
  request: { params: idParams },
  responses: {
    204: { description: 'Deleted.' },
    401: tripErrors.unauthorized,
    404: tripErrors.notFound,
    500: tripErrors.internal,
    503: tripErrors.serviceUnavailable,
  },
})

// ---------------------------------------------------------------------------
// /v1/me

const meErrors = {
  badRequest: errorResponse('Malformed JSON.'),
  unauthorized: errorResponse('Missing or invalid bearer token.'),
  notFound: errorResponse(
    'The user row disappeared between sign-in and this call (a race with a concurrent delete). A token that is ' +
      'still valid after the account was deleted does not get this: it starts a fresh, empty account instead.',
  ),
  payloadTooLarge: errorResponse('Request body larger than 1 MB.'),
  unsupportedMediaType: errorResponse('Request body is not application/json.'),
  unprocessable: errorResponse('Body is valid JSON but violates the schema.'),
  internal: errorResponse('Unexpected server error.'),
  serviceUnavailable: errorResponse(
    'The token could not be checked because the auth key service is unreachable. Retry later; do not sign the user out.',
  ),
}

const meCommon = { tags: ['Me'], security: [{ bearerAuth: [] }] }

export const getMe = defineOperation({
  ...meCommon,
  operationId: 'getMe',
  method: 'get',
  path: '/v1/me',
  summary: 'Get the signed-in user profile',
  description: 'The user is created on the first authenticated request, so this never answers 404 for a fresh sign-in.',
  responses: {
    200: { description: 'The profile.', content: { 'application/json': { schema: userSchema } } },
    401: meErrors.unauthorized,
    404: meErrors.notFound,
    500: meErrors.internal,
    503: meErrors.serviceUnavailable,
  },
})

export const updateMe = defineOperation({
  ...meCommon,
  operationId: 'updateMe',
  method: 'patch',
  path: '/v1/me',
  summary: 'Update the profile',
  description: 'Changes `displayName` and/or `locale`. Absent fields are unchanged; `null` clears a field.',
  request: {
    body: {
      required: true,
      description: 'The fields to change; at least one.',
      content: { 'application/json': { schema: updateUserSchema } },
    },
  },
  responses: {
    200: { description: 'The updated profile.', content: { 'application/json': { schema: userSchema } } },
    400: meErrors.badRequest,
    401: meErrors.unauthorized,
    404: meErrors.notFound,
    413: meErrors.payloadTooLarge,
    415: meErrors.unsupportedMediaType,
    422: meErrors.unprocessable,
    500: meErrors.internal,
    503: meErrors.serviceUnavailable,
  },
})

export const deleteMe = defineOperation({
  ...meCommon,
  operationId: 'deleteMe',
  method: 'delete',
  path: '/v1/me',
  summary: 'Delete the account',
  description:
    'Permanently deletes the user and all their trips, then asks the identity provider to delete the sign-in ' +
    'account. Provider cleanup is best effort: a failure is logged and does not fail the request. Not undoable. ' +
    'An app that signed the user in with Apple must send `X-Apple-Authorization-Code`, obtained by asking Apple ' +
    'for a fresh authorization at deletion time (a code is single-use and expires after about 5 minutes); the ' +
    "server uses it to revoke the user's Sign in with Apple token, as Apple requires. Revoking is also best effort. " +
    'Idempotent: repeating the call with a token that is still valid (for example after a lost answer) is ' +
    'again 204; there is no 404 here. Send the Apple code again on a retry, since the first one may have been used.',
  request: {
    headers: z.object({
      'X-Apple-Authorization-Code': z
        .string()
        .max(2048)
        .optional()
        .openapi({ description: 'Fresh Sign in with Apple authorization code. Omit for other sign-in methods.' }),
    }),
  },
  responses: {
    204: { description: 'Deleted.' },
    401: meErrors.unauthorized,
    500: meErrors.internal,
    503: meErrors.serviceUnavailable,
  },
})

// ---------------------------------------------------------------------------
// /v1/me/devices

const deviceErrors = {
  badRequest: errorResponse('Malformed JSON.'),
  unauthorized: errorResponse('Missing or invalid bearer token.'),
  notFound: errorResponse('`installId` is not a UUID.'),
  payloadTooLarge: errorResponse('Request body larger than 1 MB.'),
  unsupportedMediaType: errorResponse('Request body is not application/json.'),
  unprocessable: errorResponse(
    'Body is valid JSON but a value is out of range or not allowed; the message names the field.',
  ),
  internal: errorResponse('Unexpected server error.'),
  serviceUnavailable: errorResponse(
    'The token could not be checked because the auth key service is unreachable. Retry later; do not sign the user out.',
  ),
}

export const testDevicePush = defineOperation({
  tags: ['Devices'],
  security: [{ bearerAuth: [] }],
  operationId: 'testDevicePush',
  method: 'post',
  path: '/v1/me/devices/{installId}/test',
  summary: 'Send a test push to this device',
  description:
    "Sends a short literal-text notification to the caller's own registered device, to check delivery on a real " +
    'phone. Answers 404 in production (`APP_ENV=prod`), where this route is off, and for a device that is missing or ' +
    'belongs to someone else. 409: APNs said the token is dead, so the record was removed; register again. 502: APNs ' +
    'did not deliver (the message says why). 503: the server has no APNs credentials.',
  request: { params: installIdParamSchema },
  responses: {
    200: {
      description: 'APNs accepted the notification.',
      content: {
        'application/json': { schema: z.object({ delivered: z.literal(true) }).openapi('TestPushResult') },
      },
    },
    401: deviceErrors.unauthorized,
    404: errorResponse(
      "The device is missing or not the caller's, the route is off in production, or `installId` is not a UUID.",
    ),
    409: errorResponse('APNs rejected the device token; the record was removed.'),
    500: deviceErrors.internal,
    502: errorResponse('APNs did not deliver the notification.'),
    503: errorResponse('Push is not configured on this server, or the token could not be checked (auth service down).'),
  },
})

const deviceCommon = { tags: ['Devices'], security: [{ bearerAuth: [] }] }

export const putDevice = defineOperation({
  ...deviceCommon,
  operationId: 'putDevice',
  method: 'put',
  path: '/v1/me/devices/{installId}',
  summary: 'Register or update this device for push notifications',
  description:
    'Idempotent upsert of one record per app install. `installId` is a random UUID the app makes once per install ' +
    'for this feature only. If the id already belongs to another user, the record moves to the caller: the same ' +
    'phone signed in to a different account. A user keeps at most 20 devices; the least recently active are dropped. ' +
    'The app calls this after sign-in when notifications are allowed, when APNs hands out a new token, when the app ' +
    'becomes active and when a setting in the record changes. A guest never calls it.',
  request: {
    params: installIdParamSchema,
    body: {
      required: true,
      description: 'The device record.',
      content: { 'application/json': { schema: deviceInputSchema } },
    },
  },
  responses: {
    200: { description: 'The stored record.', content: { 'application/json': { schema: deviceSchema } } },
    400: deviceErrors.badRequest,
    401: deviceErrors.unauthorized,
    404: deviceErrors.notFound,
    413: deviceErrors.payloadTooLarge,
    415: deviceErrors.unsupportedMediaType,
    422: deviceErrors.unprocessable,
    500: deviceErrors.internal,
    503: deviceErrors.serviceUnavailable,
  },
})

export const deleteDevice = defineOperation({
  ...deviceCommon,
  operationId: 'deleteDevice',
  method: 'delete',
  path: '/v1/me/devices/{installId}',
  summary: 'Remove this device from push notifications',
  description:
    'Idempotent: 204 whether or not the record existed, and also when it belongs to someone else (that is not ' +
    'revealed, and the other account keeps it). The app calls it before sign-out, on session end, account deletion, ' +
    'when the notification permission is turned off and when the feature flag is turned off.',
  request: { params: installIdParamSchema },
  responses: {
    204: { description: 'The device is not registered for this account any more.' },
    401: deviceErrors.unauthorized,
    404: deviceErrors.notFound,
    500: deviceErrors.internal,
    503: deviceErrors.serviceUnavailable,
  },
})

// ---------------------------------------------------------------------------

/**
 * Every published operation, in the order of `paths` in openapi.yaml. The operator-only admin export
 * (`POST /v1/admin/export`) is deliberately not here: it is not part of the published contract.
 */
export const OPERATIONS = [
  getConfig,
  getHealth,
  listTrips,
  createTrip,
  getTrip,
  replaceTrip,
  renameTrip,
  deleteTrip,
  getMe,
  updateMe,
  deleteMe,
  putDevice,
  deleteDevice,
  testDevicePush,
] as const

/** Operations that are not published in openapi.yaml but are routes in template.yaml and a handler. */
export const UNPUBLISHED_ROUTE_KEYS = ['POST /v1/admin/export', 'POST /v1/admin/announcements'] as const

/** `METHOD /path`, the routeKey API Gateway puts on the event (`GET /v1/trips/{id}`). */
export function routeKey(operation: Pick<RouteConfig, 'method' | 'path'>): string {
  return `${operation.method.toUpperCase()} ${operation.path}`
}

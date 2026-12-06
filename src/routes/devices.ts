import { createRoute } from '@hono/zod-openapi'
import type { PushDeps } from '../push/types.js'
import type { DeviceRepo } from '../repo/devices.js'
import { deviceInputSchema, deviceSchema, installIdParamSchema } from '../schemas/device.js'
import { errorSchema } from '../schemas/trip.js'
import type { MeApp } from './me.js'

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: errorSchema } },
})

const errors = {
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

const common = { tags: ['Devices'], security: [{ bearerAuth: [] }] }

const putDevice = createRoute({
  ...common,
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
    400: errors.badRequest,
    401: errors.unauthorized,
    404: errors.notFound,
    413: errors.payloadTooLarge,
    415: errors.unsupportedMediaType,
    422: errors.unprocessable,
    500: errors.internal,
    503: errors.serviceUnavailable,
  },
})

const deleteDevice = createRoute({
  ...common,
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
    401: errors.unauthorized,
    404: errors.notFound,
    500: errors.internal,
    503: errors.serviceUnavailable,
  },
})

export function registerDeviceRoutes(app: MeApp, devices: DeviceRepo, push: PushDeps): void {
  app.openapi(putDevice, async (c) => {
    const { installId } = c.req.valid('param')
    const device = await devices.upsert(c.get('userId'), installId, c.req.valid('json'), push.topic)
    return c.json(device, 200)
  })

  app.openapi(deleteDevice, async (c) => {
    await devices.remove(c.get('userId'), c.req.valid('param').installId)
    return c.body(null, 204)
  })
}

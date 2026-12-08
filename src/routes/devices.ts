import { createRoute, z } from '@hono/zod-openapi'
import { badGateway, conflict, notFound, pushUnavailable, unprocessable } from '../errors.js'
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

const testDevicePush = createRoute({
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
    401: errors.unauthorized,
    404: errorResponse(
      "The device is missing or not the caller's, the route is off in production, or `installId` is not a UUID.",
    ),
    409: errorResponse('APNs rejected the device token; the record was removed.'),
    500: errors.internal,
    502: errorResponse('APNs did not deliver the notification.'),
    503: errorResponse('Push is not configured on this server, or the token could not be checked (auth service down).'),
  },
})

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

/** A test push that APNs cannot deliver within this time is not worth delivering. */
const TEST_PUSH_TTL_MS = 60 * 60 * 1000

export function registerDeviceRoutes(app: MeApp, devices: DeviceRepo, push: PushDeps): void {
  app.openapi(putDevice, async (c) => {
    const { installId } = c.req.valid('param')
    const body = c.req.valid('json')
    // Only bundle ids this server sends for: a typo or a foreign app would store a token that can never receive.
    if (push.topics && !push.topics.includes(body.bundleId)) {
      throw unprocessable('bundleId: not one of the bundle ids this server sends notifications for')
    }
    const device = await devices.upsert(c.get('userId'), installId, body)
    return c.json(device, 200)
  })

  app.openapi(deleteDevice, async (c) => {
    await devices.remove(c.get('userId'), c.req.valid('param').installId)
    return c.body(null, 204)
  })

  app.openapi(testDevicePush, async (c) => {
    if (!push.testRouteEnabled) throw notFound()
    const target = await devices.getPushTarget(c.get('userId'), c.req.valid('param').installId)
    if (!target) throw notFound()
    if (!push.sender) throw pushUnavailable()

    const result = await push.sender
      .send(target, {
        title: 'Imontour',
        body: 'Test notification',
        kind: 'test',
        expiresAt: new Date(Date.now() + TEST_PUSH_TTL_MS),
      })
      .catch((err: unknown) => {
        console.error(`test push failed (request ${c.get('requestId') ?? '-'})`, err)
        return null
      })
    if (!result) throw badGateway('Push was not delivered: the sender failed')
    if (result.kind === 'token_invalid') {
      // APNs will never accept this token again; stop keeping it.
      await devices.remove(c.get('userId'), c.req.valid('param').installId, target.token)
      throw conflict(`APNs rejected the device token (${result.reason}); the device was removed. Register it again.`)
    }
    if (result.kind === 'failed') {
      throw badGateway(`Push was not delivered: ${result.status ?? 'network error'} ${result.reason}`.trim())
    }
    return c.json({ delivered: true as const }, 200)
  })
}

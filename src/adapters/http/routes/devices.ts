/**
 * Device (push registration) routes (the users function). They call the DeviceRepository and PushSender ports
 * directly: devices have no use cases yet (docs/architecture/layering.md, known gaps).
 * The operations are declared in ../contract/operations.ts.
 */

import type { DeviceRepository } from '../../../application/devices/DeviceRepository.js'
import type { Clock } from '../../../application/ports/Clock.js'
import type { PushSender } from '../../../application/ports/PushSender.js'
import { NotFoundError } from '../../../domain/shared/errors.js'
import { withAuth, type Authenticator } from '../auth.js'
import { parseJsonBody, parseParams } from '../body.js'
import { deviceInputSchema, installIdParamSchema } from '../contract/device.js'
import { badGateway, conflict, pushUnavailable, unprocessable } from '../errors.js'
import { limitBody, type RouteTable } from '../handler.js'
import { json, noContent } from '../response.js'

export type PushConfig = {
  /** Null when push is not configured. */
  sender: PushSender | null
  /** Bundle ids a device may register with (the topics this server sends for); null when push is not configured. */
  topics: readonly string[] | null
  /** The test-push route is for dev and staging checks on a real device; off (404) in production. */
  testRouteEnabled: boolean
}

export type DeviceRoutesDeps = {
  devices: DeviceRepository
  push: PushConfig
  clock: Clock
  authenticate: Authenticator
}

/** A test push that APNs cannot deliver within this time is not worth delivering. */
const TEST_PUSH_TTL_MS = 60 * 60 * 1000

export function deviceRoutes({ devices, push, clock, authenticate }: DeviceRoutesDeps): RouteTable {
  return {
    'PUT /v1/me/devices/{installId}': withAuth(
      authenticate,
      limitBody(async (event, { userId }) => {
        const { installId } = parseParams(event, installIdParamSchema)
        const body = parseJsonBody(event, deviceInputSchema)
        // Only bundle ids this server sends for: a typo or a foreign app would store a token that can never receive.
        if (push.topics && !push.topics.includes(body.bundleId)) {
          throw unprocessable('bundleId: not one of the bundle ids this server sends notifications for')
        }
        return json(200, await devices.upsert(userId, installId, body))
      }),
    ),

    'DELETE /v1/me/devices/{installId}': withAuth(authenticate, async (event, { userId }) => {
      await devices.remove(userId, parseParams(event, installIdParamSchema).installId)
      return noContent()
    }),

    'POST /v1/me/devices/{installId}/test': withAuth(
      authenticate,
      limitBody(async (event, { userId, requestId }) => {
        const { installId } = parseParams(event, installIdParamSchema)
        if (!push.testRouteEnabled) throw new NotFoundError()
        const target = await devices.getPushTarget(userId, installId)
        if (!target) throw new NotFoundError()
        if (!push.sender) throw pushUnavailable()

        const result = await push.sender
          .send(target, {
            title: 'Imontour',
            body: 'Test notification',
            kind: 'test',
            expiresAt: new Date(clock.now().getTime() + TEST_PUSH_TTL_MS),
          })
          .catch((err: unknown) => {
            console.error(`test push failed (request ${requestId})`, err)
            return null
          })
        if (!result) throw badGateway('Push was not delivered: the sender failed')
        if (result.kind === 'token_invalid') {
          // APNs will never accept this token again; stop keeping it.
          await devices.remove(userId, installId, target.token)
          throw conflict(
            `APNs rejected the device token (${result.reason}); the device was removed. Register it again.`,
          )
        }
        if (result.kind === 'failed') {
          throw badGateway(`Push was not delivered: ${result.status ?? 'network error'} ${result.reason}`.trim())
        }
        return json(200, { delivered: true })
      }),
    ),
  }
}

/**
 * Device (push registration) HTTP routes. Route definitions: ../contract/devices.ts.
 */

import type { OpenAPIHono } from '@hono/zod-openapi'
import { NotFoundError } from '../../../domain/shared/errors.js'
import type { DeviceRepository } from '../../../application/devices/DeviceRepository.js'
import type { PushSender } from '../../../application/ports/PushSender.js'
import { badGateway, conflict, pushUnavailable, unprocessable } from '../http/errors.js'
import type { AuthVariables } from '../middleware/auth.js'
import { deleteDevice, putDevice, testDevicePush } from '../contract/devices.js'

export type PushDeps = {
  /** Null when push is not configured. */
  sender: PushSender | null
  /** Bundle ids a device may register with (the topics this server sends for); null when push is not configured. */
  topics: readonly string[] | null
  testRouteEnabled: boolean
}

/** A test push that APNs cannot deliver within this time is not worth delivering. */
const TEST_PUSH_TTL_MS = 60 * 60 * 1000

export function registerDeviceRoutes(
  app: OpenAPIHono<{ Variables: AuthVariables }>,
  devices: DeviceRepository,
  push: PushDeps,
): void {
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
    if (!push.testRouteEnabled) throw new NotFoundError()
    const target = await devices.getPushTarget(c.get('userId'), c.req.valid('param').installId)
    if (!target) throw new NotFoundError()
    if (!push.sender) throw pushUnavailable()

    const result = await push.sender
      .send(target, {
        title: 'Imontour',
        body: 'Test notification',
        kind: 'test',
        expiresAt: new Date(Date.now() + TEST_PUSH_TTL_MS),
      })
      .catch((err: unknown) => {
        console.error(`test push failed (request ${c.get('requestId' as never) ?? '-'})`, err)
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

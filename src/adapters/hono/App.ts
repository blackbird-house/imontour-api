/**
 * Application factory — creates the Hono app from injected dependencies.
 * No I/O here; just wiring.
 */

import { OpenAPIHono } from '@hono/zod-openapi'
import { bodyLimit } from 'hono/body-limit'
import { logger } from 'hono/logger'
import { requestId } from 'hono/request-id'
import { MAX_BODY_BYTES } from '../http/body.js'
import type { AppleTokenRevoker } from '../../application/ports/AppleTokenRevoker.js'
import type { IdentityProviderAdmin } from '../../application/ports/IdentityProviderAdmin.js'
import type { IdentityVerifier } from '../../application/ports/IdentityVerifier.js'
import type { RemoteConfigSource } from '../../application/ports/RemoteConfigSource.js'
import type { HealthCheck } from '../../application/ports/HealthCheck.js'
import type { IdentityRepository } from '../../application/users/IdentityRepository.js'
import type { TripService } from '../../application/trips/TripService.js'
import type { UserService } from '../../application/users/UserService.js'
import type { UserExportReader } from '../../application/admin/UserExportReader.js'
import type { DeviceRepository } from '../../application/devices/DeviceRepository.js'
import { errorHandler, payloadTooLarge } from './http/errors.js'
import { validationHook } from './http/validation.js'
import { bearerAuthMiddleware, type AuthVariables } from './middleware/auth.js'
import { adminRoutes } from './routes/admin.js'
import { configRoute } from './routes/config.js'
import { registerDeviceRoutes, type PushDeps } from './routes/devices.js'
import { healthRoute } from './routes/health.js'
import { registerMeRoutes } from './routes/me.js'
import { registerTripRoutes } from './routes/trips.js'

export { MAX_BODY_BYTES }

export type AppDeps = {
  tripService: TripService
  userService: UserService
  userExports: UserExportReader
  verifier: IdentityVerifier
  identityRepo: IdentityRepository
  identityAdmin: IdentityProviderAdmin
  appleRevoker: AppleTokenRevoker
  health: HealthCheck
  remoteConfig: RemoteConfigSource
  devices: DeviceRepository
  push: PushDeps
  adminApiKey?: string
}

export function createApp(
  deps: AppDeps,
  opts: { requestLog?: boolean } = {},
): OpenAPIHono<{ Variables: AuthVariables }> {
  const app = new OpenAPIHono<{ Variables: AuthVariables }>({ defaultHook: validationHook })
  app.use(requestId())
  if (opts.requestLog) app.use(logger())
  app.onError(errorHandler)
  app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Not found' } }, 404))

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  })

  const auth = bearerAuthMiddleware(deps.verifier, deps.identityRepo)
  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw payloadTooLarge()
    },
  })

  app.use('/v1/trips/*', auth)
  app.use('/v1/me*', auth)
  app.on(['POST', 'PUT', 'PATCH'], '/v1/trips/*', limitBody)
  app.on(['POST', 'PUT', 'PATCH'], '/v1/me', limitBody)
  app.on(['POST', 'PUT', 'PATCH'], '/v1/me/*', limitBody)

  app.route('/v1', configRoute(deps.remoteConfig))
  app.route('/v1', healthRoute(deps.health))
  if (deps.adminApiKey) app.route('/v1/admin', adminRoutes(deps.userExports, deps.adminApiKey))

  registerTripRoutes(app, deps.tripService)
  registerMeRoutes(app, deps.userService, deps.identityAdmin, deps.appleRevoker)
  registerDeviceRoutes(app, deps.devices, deps.push)

  return app
}

/**
 * Lambda handler for the Users domain.
 * Routes: GET/PATCH/DELETE /v1/me
 *         PUT/DELETE /v1/me/devices/{installId}
 *         POST /v1/me/devices/{installId}/test
 *
 * Bootstraps only the deps this domain needs:
 *   - DynamoUserRepository + DynamoDeviceRepository
 *   - the user use cases (GetMe, UpdateMe, DeleteAccount), with the system clock
 *   - JwtVerifier + DynamoIdentityRepository (auth)
 *   - CognitoIdentityProviderAdmin (when USER_POOL_ID is set; a no-op otherwise), AppleIdTokenRevoker
 */

import { handle } from 'hono/aws-lambda'
import { OpenAPIHono } from '@hono/zod-openapi'
import { requestId } from 'hono/request-id'
import { bodyLimit } from 'hono/body-limit'
import { loadConfig } from '../src/env.js'
import { createDynamoClient } from '../src/adapters/dynamo/client.js'
import { DynamoUserRepository } from '../src/adapters/dynamo/DynamoUserRepository.js'
import { DynamoIdentityRepository } from '../src/adapters/dynamo/DynamoIdentityRepository.js'
import { createUserUseCases } from '../src/application/users/UserUseCases.js'
import { systemClock } from '../src/adapters/system/systemClock.js'
import { JwtVerifier } from '../src/adapters/auth/JwtVerifier.js'
import { createIdentityProviderAdmin } from '../src/adapters/auth/CognitoIdentityProviderAdmin.js'
import { AppleIdTokenRevoker, NoopAppleTokenRevoker } from '../src/adapters/auth/AppleIdTokenRevoker.js'
import { bearerAuthMiddleware, type AuthVariables } from '../src/adapters/hono/middleware/auth.js'
import { registerMeRoutes } from '../src/adapters/hono/routes/me.js'
import { registerDeviceRoutes } from '../src/adapters/hono/routes/devices.js'
import { DynamoDeviceRepository } from '../src/adapters/dynamo/DynamoDeviceRepository.js'
import { createApnsSender } from '../src/adapters/push/ApnsSender.js'
import { errorHandler, payloadTooLarge } from '../src/adapters/hono/http/errors.js'
import { validationHook } from '../src/adapters/hono/http/validation.js'
import { MAX_BODY_BYTES } from '../src/adapters/hono/App.js'

function buildApp() {
  const config = loadConfig(process.env)
  const db = createDynamoClient()
  const table = config.dynamoTable

  const userRepo = new DynamoUserRepository(db, table)
  const identityRepo = new DynamoIdentityRepository(db, table)
  const verifier = new JwtVerifier(config.auth)
  // DELETE /v1/me also deletes the Cognito user (USER_POOL_ID comes from template.yaml).
  const identityAdmin = createIdentityProviderAdmin(config.userPoolId)
  const appleRevoker = config.apple ? new AppleIdTokenRevoker(config.apple) : new NoopAppleTokenRevoker()
  const users = createUserUseCases({ users: userRepo, identityAdmin, appleRevoker, clock: systemClock })

  const app = new OpenAPIHono<{ Variables: AuthVariables }>({ defaultHook: validationHook })
  app.use(requestId())
  app.onError(errorHandler)

  const auth = bearerAuthMiddleware(verifier, identityRepo)
  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw payloadTooLarge()
    },
  })

  app.use('/v1/me*', auth)
  app.on(['POST', 'PUT', 'PATCH'], '/v1/me', limitBody)
  app.on(['POST', 'PUT', 'PATCH'], '/v1/me/*', limitBody)

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  })
  registerMeRoutes(app, users)
  registerDeviceRoutes(app, new DynamoDeviceRepository(db, table), {
    sender: config.apns ? createApnsSender(config.apns) : null,
    topics: config.apns?.topics ?? null,
    // The test-push route is for dev and staging checks on a real device; it does not exist in production.
    testRouteEnabled: config.appEnv !== 'prod',
  })

  return app
}

const app = buildApp()
export const handler = handle(app)

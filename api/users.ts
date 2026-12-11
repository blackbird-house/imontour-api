/**
 * Lambda handler for the Users domain.
 * Routes: GET/PATCH/DELETE /v1/me
 *         PUT/DELETE /v1/me/devices/{installId}
 *         POST /v1/me/devices/{installId}/test
 *
 * Bootstraps only the deps this domain needs:
 *   - DynamoUserRepository + DynamoDeviceRepository
 *   - UserService
 *   - JwtVerifier + DynamoIdentityRepository (auth)
 *   - NoopIdentityProviderAdmin, AppleRevoker
 */

import { handle } from 'hono/aws-lambda'
import { OpenAPIHono } from '@hono/zod-openapi'
import { requestId } from 'hono/request-id'
import { bodyLimit } from 'hono/body-limit'
import { loadConfig } from '../src/env.js'
import { createDynamoClient } from '../src/infrastructure/dynamo/client.js'
import { DynamoUserRepository } from '../src/infrastructure/dynamo/DynamoUserRepository.js'
import { DynamoIdentityRepository } from '../src/infrastructure/dynamo/DynamoIdentityRepository.js'
import { UserService } from '../src/domain/users/UserService.js'
import { JwtVerifier } from '../src/auth/JwtVerifier.js'
import { NoopIdentityProviderAdmin } from '../src/auth/IdentityProviderAdmin.js'
import { AppleTokenRevoker, NoopAppleRevoker } from '../src/auth/AppleRevoker.js'
import { bearerAuthMiddleware, type AuthVariables } from '../src/application/middleware/auth.js'
import { registerMeRoutes } from '../src/application/routes/me.js'
import { errorHandler } from '../src/application/http/errors.js'
import { validationHook } from '../src/application/http/validation.js'
import { MAX_BODY_BYTES } from '../src/application/App.js'

function buildApp() {
  const config = loadConfig(process.env)
  const db = createDynamoClient()
  const table = config.dynamoTable

  const userRepo = new DynamoUserRepository(db, table)
  const identityRepo = new DynamoIdentityRepository(db, table)
  const verifier = new JwtVerifier(config.auth)
  const userService = new UserService(userRepo)
  const identityAdmin = new NoopIdentityProviderAdmin()
  const appleRevoker = config.apple ? new AppleTokenRevoker(config.apple) : new NoopAppleRevoker()

  const app = new OpenAPIHono<{ Variables: AuthVariables }>({ defaultHook: validationHook })
  app.use(requestId())
  app.onError(errorHandler)

  const auth = bearerAuthMiddleware(verifier, identityRepo)
  const limitBody = bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: () => {
      throw Object.assign(new Error('Payload too large'), { status: 413, code: 'payload_too_large' })
    },
  })

  app.use('/v1/me*', auth)
  app.on(['POST', 'PUT', 'PATCH'], '/v1/me', limitBody)

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  })
  registerMeRoutes(app, userService, identityAdmin, appleRevoker)

  return app
}

const app = buildApp()
export const handler = handle(app)

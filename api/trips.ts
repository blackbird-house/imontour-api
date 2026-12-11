/**
 * Lambda handler for the Trips domain.
 * Routes: GET/POST /v1/trips, GET/PUT/PATCH/DELETE /v1/trips/{id}
 *
 * Bootstraps only the deps this domain needs:
 *   - DynamoTripRepository
 *   - TripService
 *   - JwtVerifier + DynamoIdentityRepository (auth)
 */

import { handle } from 'hono/aws-lambda'
import { OpenAPIHono } from '@hono/zod-openapi'
import { requestId } from 'hono/request-id'
import { bodyLimit } from 'hono/body-limit'
import { loadConfig } from '../src/env.js'
import { createDynamoClient } from '../src/infrastructure/dynamo/client.js'
import { DynamoTripRepository } from '../src/infrastructure/dynamo/DynamoTripRepository.js'
import { DynamoIdentityRepository } from '../src/infrastructure/dynamo/DynamoIdentityRepository.js'
import { TripService } from '../src/domain/trips/TripService.js'
import { JwtVerifier } from '../src/auth/JwtVerifier.js'
import { bearerAuthMiddleware, type AuthVariables } from '../src/application/middleware/auth.js'
import { registerTripRoutes } from '../src/application/routes/trips.js'
import { errorHandler } from '../src/application/http/errors.js'
import { validationHook } from '../src/application/http/validation.js'
import { MAX_BODY_BYTES } from '../src/application/App.js'

function buildApp() {
  const config = loadConfig(process.env)
  const db = createDynamoClient()
  const table = config.dynamoTable

  const tripRepo = new DynamoTripRepository(db, table)
  const identityRepo = new DynamoIdentityRepository(db, table)
  const verifier = new JwtVerifier(config.auth)
  const tripService = new TripService(tripRepo)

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

  app.use('/v1/trips/*', auth)
  app.on(['POST', 'PUT', 'PATCH'], '/v1/trips/*', limitBody)

  app.openAPIRegistry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  })
  registerTripRoutes(app, tripService)

  return app
}

// Build once per cold start; reuse across warm invocations.
const app = buildApp()
export const handler = handle(app)

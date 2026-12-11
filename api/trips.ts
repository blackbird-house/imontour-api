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
import { createDynamoClient } from '../src/adapters/dynamo/client.js'
import { DynamoTripRepository } from '../src/adapters/dynamo/DynamoTripRepository.js'
import { DynamoIdentityRepository } from '../src/adapters/dynamo/DynamoIdentityRepository.js'
import { TripService } from '../src/application/trips/TripService.js'
import { JwtVerifier } from '../src/adapters/auth/JwtVerifier.js'
import { bearerAuthMiddleware, type AuthVariables } from '../src/adapters/hono/middleware/auth.js'
import { registerTripRoutes } from '../src/adapters/hono/routes/trips.js'
import { errorHandler, payloadTooLarge } from '../src/adapters/hono/http/errors.js'
import { validationHook } from '../src/adapters/hono/http/validation.js'
import { MAX_BODY_BYTES } from '../src/adapters/hono/App.js'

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
      throw payloadTooLarge()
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

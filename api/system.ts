/**
 * Lambda handler for public system routes.
 * Routes: GET /v1/health, GET /v1/config
 *
 * No auth. No DynamoDB writes.
 * Health check does a DescribeTable to verify connectivity.
 */

import { handle } from 'hono/aws-lambda'
import { OpenAPIHono } from '@hono/zod-openapi'
import { requestId } from 'hono/request-id'
import { loadConfig } from '../src/env.js'
import { createDynamoClient } from '../src/adapters/dynamo/client.js'
import { DynamoHealthAdapter } from '../src/adapters/dynamo/DynamoHealthAdapter.js'
import { FileRemoteConfigAdapter } from '../src/adapters/config/FileRemoteConfigAdapter.js'
import { healthRoute } from '../src/adapters/hono/routes/health.js'
import { configRoute } from '../src/adapters/hono/routes/config.js'
import { errorHandler } from '../src/adapters/hono/http/errors.js'
import { validationHook } from '../src/adapters/hono/http/validation.js'

function buildApp() {
  const config = loadConfig(process.env)
  const db = createDynamoClient()

  const health = new DynamoHealthAdapter(db, config.dynamoTable)
  const remoteConfig = new FileRemoteConfigAdapter(config.configFile)

  const app = new OpenAPIHono({ defaultHook: validationHook })
  app.use(requestId())
  app.onError(errorHandler)

  app.route('/v1', healthRoute(health))
  app.route('/v1', configRoute(remoteConfig))

  return app
}

const app = buildApp()
export const handler = handle(app)

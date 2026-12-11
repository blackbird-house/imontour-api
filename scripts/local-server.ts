/**
 * Runs the API locally: every route in `template.yaml` served by the same Lambda handlers that are deployed,
 * in one process, on DynamoDB Local. Configuration comes from `.env` (see `env/local.env.example`).
 *
 *   npm run local        starts DynamoDB Local (docker), creates the table, then this server
 *
 * There is no API Gateway here, so with `APP_ENV=local` the handlers check the bearer token themselves
 * (HS256, AUTH_JWT_SECRET); `npm run token` signs one. Code changes need a restart.
 */

import { readFileSync } from 'node:fs'
import { assertLocalEndpoint } from './lib/localDynamo.js'
import { createLocalServer, type LambdaHandler } from './lib/localServer.js'
import { routesFromTemplate } from './lib/localRoutes.js'

if (process.env.APP_ENV !== 'local') {
  console.error('npm run local needs APP_ENV=local (copy env/local.env.example to .env).')
  process.exit(1)
}
const endpoint = process.env.AWS_ENDPOINT_URL_DYNAMODB
if (!endpoint) {
  console.error(
    'AWS_ENDPOINT_URL_DYNAMODB is not set: without it the handlers would call real AWS. See env/local.env.example.',
  )
  process.exit(1)
}

try {
  assertLocalEndpoint(endpoint)
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}

const loaded = new Map<string, Promise<LambdaHandler>>()
const loadHandler = (name: string) => {
  let handler = loaded.get(name)
  if (!handler) {
    handler = import(`../src/handlers/${name}.ts`).then((m: { handler: LambdaHandler }) => m.handler)
    loaded.set(name, handler)
  }
  return handler
}

const routes = routesFromTemplate(readFileSync('template.yaml', 'utf8'))
const port = Number.parseInt(process.env.PORT ?? '3000', 10)
createLocalServer({ routes, loadHandler }).listen(port, '127.0.0.1', () => {
  console.log(
    `imontour-api (local) on http://localhost:${port}, DynamoDB at ${endpoint}, table ${process.env.DYNAMODB_TABLE}`,
  )
  console.log(`${routes.length} routes from template.yaml. Token: npm run -s token`)
})

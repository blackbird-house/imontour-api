/**
 * Creates the DynamoDB Local table from the `Table` resource in `template.yaml`. Safe to repeat.
 *
 *   npm run dynamo:init            table name from DYNAMODB_TABLE (default imontour-local)
 *
 * The endpoint is AWS_ENDPOINT_URL_DYNAMODB (default http://127.0.0.1:8000). Never run it against
 * a real AWS endpoint: it refuses anything that is not a local address.
 */

import { readFileSync } from 'node:fs'
import { assertLocalEndpoint, createLocalClient, ensureTable, isReachable, localEndpoint } from './lib/localDynamo.js'
import { tableDefinitionFromTemplate } from './lib/tableDefinition.js'

const endpoint = localEndpoint()
try {
  assertLocalEndpoint(endpoint)
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}

const tableName = process.env.DYNAMODB_TABLE || 'imontour-local'
const client = createLocalClient(endpoint)

if (!(await isReachable(client, 5000))) {
  console.error(`DynamoDB Local is not answering at ${endpoint}. Start it with: docker compose up -d --wait`)
  process.exit(1)
}

const created = await ensureTable(client, tableDefinitionFromTemplate(readFileSync('template.yaml', 'utf8'), tableName))
console.log(created ? `Created table ${tableName} at ${endpoint}` : `Table ${tableName} already exists at ${endpoint}`)

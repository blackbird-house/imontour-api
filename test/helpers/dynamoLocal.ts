/**
 * DynamoDB Local for adapter tests. `npm run dynamo:up` starts it; without it the suites that use
 * this helper are skipped (not failed) with a message saying how to start it.
 *
 * Each suite gets its own table (same keys as `template.yaml`), so suites never see each other's items.
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { DeleteTableCommand } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'
import {
  assertLocalEndpoint,
  createLocalClient,
  ensureTable,
  isReachable,
  localEndpoint,
} from '../../scripts/lib/localDynamo.js'
import { tableDefinitionFromTemplate } from '../../scripts/lib/tableDefinition.js'
import type { DynamoDb } from '../../src/adapters/dynamo/client.js'

const endpoint = localEndpoint()
assertLocalEndpoint(endpoint)
const raw = createLocalClient(endpoint)

/** Top-level `await`: true when DynamoDB Local answers. Use as `describe.skipIf(!dynamoLocalAvailable)`. */
export const dynamoLocalAvailable = await isReachable(raw)

if (!dynamoLocalAvailable) {
  console.warn(
    `[dynamo-local] Not reachable at ${endpoint}: the DynamoDB Local suites are skipped. ` +
      'Start it with `npm run dynamo:up`, then run `npm run test:local`.',
  )
}

const template = readFileSync('template.yaml', 'utf8')

export interface LocalTable {
  /** Document client, as the adapters take it. */
  db: DynamoDb
  tableName: string
  drop(): Promise<void>
}

export async function createLocalTable(): Promise<LocalTable> {
  const tableName = `imontour-test-${randomUUID()}`
  await ensureTable(raw, tableDefinitionFromTemplate(template, tableName))
  return {
    db: DynamoDBDocumentClient.from(raw, { marshallOptions: { removeUndefinedValues: true } }),
    tableName,
    drop: async () => {
      await raw.send(new DeleteTableCommand({ TableName: tableName }))
    },
  }
}

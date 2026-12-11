/** Helpers shared by `scripts/dynamo-local-init.ts` and the DynamoDB Local tests. */

import {
  CreateTableCommand,
  DynamoDBClient,
  ListTablesCommand,
  UpdateTimeToLiveCommand,
  waitUntilTableExists,
} from '@aws-sdk/client-dynamodb'
import type { LocalTableDefinition } from './tableDefinition.js'

export const DEFAULT_ENDPOINT = 'http://127.0.0.1:8000'

/** The DynamoDB Local endpoint: `AWS_ENDPOINT_URL_DYNAMODB` (the variable the AWS SDK reads), else port 8000 here. */
export const localEndpoint = (env: NodeJS.ProcessEnv = process.env) => env.AWS_ENDPOINT_URL_DYNAMODB || DEFAULT_ENDPOINT

/** A plain client for DynamoDB Local. It ignores credentials and region, but the SDK wants some. */
export function createLocalClient(endpoint = localEndpoint()): DynamoDBClient {
  return new DynamoDBClient({
    endpoint,
    region: 'eu-north-1',
    credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
  })
}

/** True if something answers as DynamoDB at the endpoint within `timeoutMs`. */
export async function isReachable(client: DynamoDBClient, timeoutMs = 1500): Promise<boolean> {
  try {
    await client.send(new ListTablesCommand({ Limit: 1 }), { abortSignal: AbortSignal.timeout(timeoutMs) })
    return true
  } catch {
    return false
  }
}

/** Creates the table if it is missing (and its TTL setting). Returns whether it had to be created. */
export async function ensureTable(client: DynamoDBClient, def: LocalTableDefinition): Promise<boolean> {
  const { ttlAttribute, ...create } = def
  const tableName = def.TableName
  const existing = await client.send(new ListTablesCommand({}))
  if (existing.TableNames?.includes(tableName)) return false
  await client.send(new CreateTableCommand(create))
  await waitUntilTableExists({ client, maxWaitTime: 30 }, { TableName: tableName })
  if (ttlAttribute) {
    await client.send(
      new UpdateTimeToLiveCommand({
        TableName: tableName,
        TimeToLiveSpecification: { AttributeName: ttlAttribute, Enabled: true },
      }),
    )
  }
  return true
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '::1', '[::1]', 'host.docker.internal', 'dynamodb-local']

/** Throws unless the endpoint is a local address: nothing here may create or drop tables on real AWS. */
export function assertLocalEndpoint(endpoint: string): void {
  const host = new URL(endpoint).hostname
  if (!LOCAL_HOSTS.includes(host)) throw new Error(`Refusing ${endpoint}: this is for DynamoDB Local only.`)
}

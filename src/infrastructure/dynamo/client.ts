/**
 * DynamoDB Document Client and single-table key builders.
 *
 * Table layout:
 *   pk=USER#<userId>  sk=PROFILE               → user record
 *   pk=USER#<userId>  sk=IDENTITY#<iss>#<sub>  → identity map
 *   pk=USER#<userId>  sk=TRIP#<tripId>          → trip document
 *   pk=USER#<userId>  sk=DEVICE#<installId>     → device record
 *
 * GSI1 (gsi1pk, gsi1sk) — identity lookup: issuer → subject → userId
 */

import { DynamoDBClient, type DynamoDBClientConfig } from '@aws-sdk/client-dynamodb'
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb'

export type DynamoDb = DynamoDBDocumentClient

export function createDynamoClient(opts: DynamoDBClientConfig = {}): DynamoDb {
  const client = new DynamoDBClient({
    region: process.env.AWS_REGION ?? 'eu-north-1',
    ...opts,
  })
  return DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  })
}

/** All PK/SK construction in one place — prevents typos across repositories. */
export const tableKeys = {
  userPk:       (userId: string)                        => `USER#${userId}`,
  profileSk:    ()                                      => 'PROFILE',
  identitySk:   (issuer: string, subject: string)      => `IDENTITY#${issuer}#${subject}`,
  tripSk:       (tripId: string)                       => `TRIP#${tripId}`,
  deviceSk:     (installId: string)                    => `DEVICE#${installId}`,
  gsi1pk:       (issuer: string)                       => `IDENTITY#${issuer}`,
  gsi1sk:       (subject: string)                      => subject,
}

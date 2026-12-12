/**
 * DynamoDB Document Client and single-table key builders.
 *
 * Table layout:
 *   pk=USER#<userId>  sk=PROFILE               → user record
 *   pk=USER#<userId>  sk=IDENTITY#<iss>#<sub>  → identity record, kept with the user (export, deletion)
 *   pk=IDENTITY#<iss>#<sub>  sk=OWNER          → which user an identity belongs to; written once with
 *                                                 attribute_not_exists(pk), so one sign-in is one user
 *   pk=USER#<userId>  sk=TRIP#<tripId>          → trip document (lsi1sk set on every write)
 *   pk=USER#<userId>  sk=DEVICE#<installId>     → device record
 *   pk=INSTALL#<installId>  sk=OWNER            → which user holds a device (moved on re-register)
 *   pk=EMAIL#<normalised email>  sk=USER#<userId>  → lookup item, one per user with an email (trimmed, lower
 *                                                 case; several users may share one email). Written in the
 *                                                 same transaction as every PROFILE write that sets the
 *                                                 email, removed with the account. The admin export Queries
 *                                                 this partition instead of scanning (ADR 0002).
 *   pk=USEDTOKEN#<sha256>  sk=USED              → a provider ID token already used to sign in; written
 *                                                 with attribute_not_exists(pk), removed by TTL (expiresAt)
 *
 * Local secondary index lsi1 (pk, lsi1sk), KEYS_ONLY, for ordered lists inside a partition (ADR 0002).
 * An item appears in it only when it sets lsi1sk:
 *   lsi1sk=TRIP#<updatedAt ISO, ms, UTC>#<tripId>  → trips newest first (serverless/4.8)
 *
 * Identities are resolved with a strongly consistent GetItem on the IDENTITY#…/OWNER item. There is
 * no global secondary index (GSI1 is gone).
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
  userPk: (userId: string) => `USER#${userId}`,
  profileSk: () => 'PROFILE',
  identitySk: (issuer: string, subject: string) => `IDENTITY#${issuer}#${subject}`,
  tripSk: (tripId: string) => `TRIP#${tripId}`,
  /** lsi1 sort key of a trip: fixed width (ISO, milliseconds, UTC), so text order is time order. */
  tripLsi1Sk: (updatedAt: string | Date, tripId: string) => `TRIP#${new Date(updatedAt).toISOString()}#${tripId}`,
  tripLsi1Prefix: () => 'TRIP#',
  deviceSk: (installId: string) => `DEVICE#${installId}`,
  installPk: (installId: string) => `INSTALL#${installId}`,
  identityOwnerPk: (issuer: string, subject: string) => `IDENTITY#${issuer}#${subject}`,
  ownerSk: () => 'OWNER',
  usedTokenPk: (tokenHash: string) => `USEDTOKEN#${tokenHash}`,
  usedTokenSk: () => 'USED',
  /** Lookup item key for an email, or null when there is nothing to look up (no or blank email). */
  emailLookupKey: (email: string | null | undefined, userId: string) => {
    const normalised = normalizeEmail(email)
    return normalised ? { pk: `EMAIL#${normalised}`, sk: `USER#${userId}` } : null
  },
  emailPk: (email: string) => `EMAIL#${normalizeEmail(email)}`,
}

/** Trimmed and lower case: the form an email takes in the EMAIL# lookup items. */
export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase()
}

/** Past its TTL: DynamoDB may not have deleted it yet, but it no longer exists for us. */
export const isExpired = (item: { expiresAt?: unknown }, now: Date): boolean =>
  typeof item.expiresAt === 'number' && item.expiresAt * 1000 <= now.getTime()

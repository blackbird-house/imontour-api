/**
 * DynamoDB adapter for the TripRepository port.
 * The list cursor is the resume key of the lsi1 index, encoded by ./cursor.ts; callers only see an opaque string.
 * Trips are listed newest first from lsi1 (keys only), then their documents are fetched with one BatchGetItem.
 */

import {
  BatchGetCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb'
import { InvalidCursorError, type Page, type PageRequest } from '../../application/shared/Page.js'
import { DuplicateTripError, StaleRevisionError } from '../../domain/trips/errors.js'
import type { Destination, Trip, TripInput } from '../../domain/trips/Trip.js'
import { decodeCursor, encodeCursor } from './cursor.js'
import type { TripRepository } from '../../application/trips/TripRepository.js'
import { tableKeys, type DynamoDb } from './client.js'

type TripItem = {
  pk: string
  sk: string
  lsi1sk: string
  tripId: string
  userId: string
  schemaVersion: number
  name: string | null
  revision: number
  destinations: Destination[]
  updatedAt: string
  createdAt: string
}

function itemToTrip(item: TripItem): Trip {
  return {
    schemaVersion: item.schemaVersion as Trip['schemaVersion'],
    id: item.tripId,
    name: item.name,
    revision: item.revision,
    updatedAt: item.updatedAt,
    destinations: item.destinations,
  }
}

/** Retries of `UnprocessedKeys` after the first attempt, and the backoff's base delay. */
const MAX_BATCH_RETRIES = 5
const BASE_DELAY_MS = 50
/** BatchGetItem takes at most 100 keys. */
const BATCH_GET_MAX_KEYS = 100

const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

type IndexKey = { pk: string; sk: string; lsi1sk: string }

/** The lsi1 resume key in a decoded cursor, or null when it is not one (wrong shape, or another user's). */
function asIndexKey(payload: Record<string, unknown>, userPk: string): IndexKey | null {
  const { pk, sk, lsi1sk } = payload
  if (pk !== userPk || typeof sk !== 'string' || typeof lsi1sk !== 'string') return null
  if (!sk.startsWith('TRIP#') || !lsi1sk.startsWith(tableKeys.tripLsi1Prefix())) return null
  if (!lsi1sk.endsWith(`#${sk.slice('TRIP#'.length)}`)) return null
  return { pk, sk, lsi1sk }
}

export class DynamoTripRepository implements TripRepository {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
  ) {}

  async list(userId: string, { limit, cursor }: PageRequest): Promise<Page<Trip>> {
    const userPk = tableKeys.userPk(userId)
    let startKey: IndexKey | undefined
    if (cursor !== undefined) {
      const decoded = decodeCursor(cursor)
      const key = decoded && asIndexKey(decoded, userPk)
      if (!key) throw new InvalidCursorError()
      startKey = key
    }

    const result = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: 'lsi1',
        KeyConditionExpression: 'pk = :pk AND begins_with(lsi1sk, :prefix)',
        ExpressionAttributeValues: { ':pk': userPk, ':prefix': tableKeys.tripLsi1Prefix() },
        ScanIndexForward: false,
        ExclusiveStartKey: startKey,
        Limit: limit + 1,
      }),
    )

    // The index returns keys only (newest first). It was asked for limit + 1 entries; the extra one only
    // tells us there is more. DynamoDB can also stop early (1 MB read cap) and return fewer entries with
    // LastEvaluatedKey set; a short page is valid, and the list is not over while LastEvaluatedKey is present.
    // The cursor is the index key of the last entry we return, so the next page starts right after it.
    // With no entries at all, LastEvaluatedKey itself is the place to resume from.
    const entries = (result.Items ?? []) as IndexKey[]
    const lastEvaluatedKey = result.LastEvaluatedKey as IndexKey | undefined
    const hasMore = entries.length > limit || !!lastEvaluatedKey
    const pageEntries = entries.slice(0, limit)
    const last = pageEntries[pageEntries.length - 1]
    const resumeKey = last ?? lastEvaluatedKey
    const nextCursor =
      hasMore && resumeKey ? encodeCursor({ pk: resumeKey.pk, sk: resumeKey.sk, lsi1sk: resumeKey.lsi1sk }) : null

    // A trip deleted since the query has no document any more: it is left out, the rest keep the index order.
    const trips = await this.batchGet(pageEntries.map(({ pk, sk }) => ({ pk, sk })))
    const items = pageEntries.flatMap((entry) => trips.get(entry.sk) ?? [])
    return { items: items.map(itemToTrip), nextCursor }
  }

  /**
   * Fetch the trip documents for `keys` (at most 100 per call, so a larger list goes in several) and return
   * them by sort key. BatchGetItem reports what it could not read as `UnprocessedKeys` (under throttling or at
   * its response size limit, with no error): those are retried with exponential backoff and full jitter, and if
   * some are still left after the retries the request fails (500) and the app retries, rather than returning a
   * page with trips silently missing.
   */
  private async batchGet(keys: { pk: string; sk: string }[]): Promise<Map<string, TripItem>> {
    const found = new Map<string, TripItem>()
    for (let from = 0; from < keys.length; from += BATCH_GET_MAX_KEYS) {
      let pending = keys.slice(from, from + BATCH_GET_MAX_KEYS)
      for (let attempt = 0; pending.length > 0; attempt++) {
        const result = await this.db.send(
          new BatchGetCommand({ RequestItems: { [this.tableName]: { Keys: pending } } }),
        )
        for (const item of (result.Responses?.[this.tableName] ?? []) as TripItem[]) found.set(item.sk, item)
        pending = (result.UnprocessedKeys?.[this.tableName]?.Keys ?? []) as { pk: string; sk: string }[]
        if (pending.length === 0) break
        if (attempt >= MAX_BATCH_RETRIES) {
          throw new Error(`Listing trips incomplete: ${pending.length} unprocessed keys after ${attempt} retries`)
        }
        await sleepFor(Math.random() * BASE_DELAY_MS * 2 ** attempt)
      }
    }
    return found
  }

  async get(userId: string, tripId: string): Promise<Trip | null> {
    return this.read(userId, tripId, false)
  }

  async getLatest(userId: string, tripId: string): Promise<Trip | null> {
    return this.read(userId, tripId, true)
  }

  private async read(userId: string, tripId: string, consistent: boolean): Promise<Trip | null> {
    const result = await this.db.send(
      new GetCommand({
        TableName: this.tableName,
        Key: { pk: tableKeys.userPk(userId), sk: tableKeys.tripSk(tripId) },
        ...(consistent ? { ConsistentRead: true } : {}),
      }),
    )
    return result.Item ? itemToTrip(result.Item as TripItem) : null
  }

  async create(userId: string, trip: Trip): Promise<void> {
    const item: TripItem = {
      pk: tableKeys.userPk(userId),
      sk: tableKeys.tripSk(trip.id),
      lsi1sk: tableKeys.tripLsi1Sk(trip.updatedAt, trip.id),
      tripId: trip.id,
      userId,
      schemaVersion: trip.schemaVersion,
      name: trip.name,
      revision: trip.revision,
      destinations: trip.destinations,
      updatedAt: trip.updatedAt,
      createdAt: trip.updatedAt,
    }
    try {
      await this.db.send(
        new PutCommand({
          TableName: this.tableName,
          Item: item,
          ConditionExpression: 'attribute_not_exists(pk)',
        }),
      )
    } catch (err) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') throw new DuplicateTripError()
      throw err
    }
  }

  async replace(
    userId: string,
    tripId: string,
    expectedRevision: number,
    input: TripInput,
    updatedAt: Date,
  ): Promise<Trip | null> {
    const now = updatedAt.toISOString()
    try {
      const result = await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { pk: tableKeys.userPk(userId), sk: tableKeys.tripSk(tripId) },
          UpdateExpression:
            'SET #name = :name, schemaVersion = :sv, destinations = :dest, revision = revision + :one, updatedAt = :now, lsi1sk = :lsi1sk',
          ConditionExpression: 'attribute_exists(pk) AND revision = :rev',
          ExpressionAttributeNames: { '#name': 'name' },
          ExpressionAttributeValues: {
            ':name': input.name ?? null,
            ':sv': input.schemaVersion,
            ':dest': input.destinations,
            ':one': 1,
            ':now': now,
            ':rev': expectedRevision,
            ':lsi1sk': tableKeys.tripLsi1Sk(updatedAt, tripId),
          },
          ReturnValues: 'ALL_NEW',
        }),
      )
      return itemToTrip(result.Attributes as TripItem)
    } catch (err) {
      if ((err as { name?: string }).name !== 'ConditionalCheckFailedException') throw err
      // Strongly consistent, so the reported currentRevision is the one that beat us, not an older one.
      const existing = await this.getLatest(userId, tripId)
      if (!existing) return null
      throw new StaleRevisionError(existing.revision)
    }
  }

  async rename(
    userId: string,
    tripId: string,
    name: string | null,
    updatedAt: Date,
    expectedRevision?: number,
  ): Promise<Trip | null> {
    const now = updatedAt.toISOString()
    const condition =
      expectedRevision !== undefined ? 'attribute_exists(pk) AND revision = :rev' : 'attribute_exists(pk)'
    const values: Record<string, unknown> = {
      ':name': name,
      ':one': 1,
      ':now': now,
      ':lsi1sk': tableKeys.tripLsi1Sk(updatedAt, tripId),
    }
    if (expectedRevision !== undefined) values[':rev'] = expectedRevision
    try {
      const result = await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { pk: tableKeys.userPk(userId), sk: tableKeys.tripSk(tripId) },
          UpdateExpression: 'SET #name = :name, revision = revision + :one, updatedAt = :now, lsi1sk = :lsi1sk',
          ConditionExpression: condition,
          ExpressionAttributeNames: { '#name': 'name' },
          ExpressionAttributeValues: values,
          ReturnValues: 'ALL_NEW',
        }),
      )
      return itemToTrip(result.Attributes as TripItem)
    } catch (err) {
      if ((err as { name?: string }).name !== 'ConditionalCheckFailedException') throw err
      // Strongly consistent, so the reported currentRevision is the one that beat us, not an older one.
      const existing = await this.getLatest(userId, tripId)
      if (!existing) return null
      throw new StaleRevisionError(existing.revision)
    }
  }

  async remove(userId: string, tripId: string): Promise<boolean> {
    try {
      await this.db.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: { pk: tableKeys.userPk(userId), sk: tableKeys.tripSk(tripId) },
          ConditionExpression: 'attribute_exists(pk)',
        }),
      )
      return true
    } catch (err) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return false
      throw err
    }
  }
}

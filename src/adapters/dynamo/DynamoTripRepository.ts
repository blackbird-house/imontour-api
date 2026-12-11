/**
 * DynamoDB adapter for the TripRepository port.
 * The list cursor is DynamoDB's resume key, encoded by ./cursor.ts; callers only see an opaque string.
 */

import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb'
import { InvalidCursorError, type Page, type PageRequest } from '../../application/shared/Page.js'
import { DuplicateTripError, StaleRevisionError } from '../../domain/trips/errors.js'
import type { Destination, Trip, TripInput } from '../../domain/trips/Trip.js'
import { decodeCursor, encodeCursor } from './cursor.js'
import type { TripRepository } from '../../application/trips/TripRepository.js'
import { tableKeys, type DynamoDb } from './client.js'

type TripItem = {
  pk: string
  sk: string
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

export class DynamoTripRepository implements TripRepository {
  constructor(
    private readonly db: DynamoDb,
    private readonly tableName: string,
  ) {}

  async list(userId: string, { limit, cursor }: PageRequest): Promise<Page<Trip>> {
    const startKey = cursor === undefined ? undefined : decodeCursor(cursor)
    if (startKey === null) throw new InvalidCursorError()

    const result = await this.db.send(
      new QueryCommand({
        TableName: this.tableName,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: { ':pk': tableKeys.userPk(userId), ':prefix': 'TRIP#' },
        ExclusiveStartKey: startKey as Record<string, unknown> | undefined,
        Limit: limit + 1,
      }),
    )

    // Query asked for limit + 1 items in key order; the extra one only tells us there is more.
    // DynamoDB can also stop early (1 MB read cap) and return fewer items with LastEvaluatedKey set;
    // a short page is valid, and the list is not over while LastEvaluatedKey is present.
    // The cursor is the key of the last item we return, so the next page starts right after it.
    // With no items at all, LastEvaluatedKey itself is the place to resume from.
    const items = (result.Items ?? []) as TripItem[]
    const lastEvaluatedKey = result.LastEvaluatedKey as { pk: string; sk: string } | undefined
    const hasMore = items.length > limit || !!lastEvaluatedKey
    const pageItems = items.slice(0, limit)
    const last = pageItems[pageItems.length - 1]
    const resumeKey = last ? { pk: last.pk, sk: last.sk } : lastEvaluatedKey
    const nextCursor = hasMore && resumeKey ? encodeCursor({ pk: resumeKey.pk, sk: resumeKey.sk }) : null

    // Order within the page is unchanged (newest first); ordering across pages is a separate bug.
    const page = [...pageItems].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))

    return { items: page.map(itemToTrip), nextCursor }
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
            'SET #name = :name, schemaVersion = :sv, destinations = :dest, revision = revision + :one, updatedAt = :now',
          ConditionExpression: 'attribute_exists(pk) AND revision = :rev',
          ExpressionAttributeNames: { '#name': 'name' },
          ExpressionAttributeValues: {
            ':name': input.name ?? null,
            ':sv': input.schemaVersion,
            ':dest': input.destinations,
            ':one': 1,
            ':now': now,
            ':rev': expectedRevision,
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
    const values: Record<string, unknown> = { ':name': name, ':one': 1, ':now': now }
    if (expectedRevision !== undefined) values[':rev'] = expectedRevision
    try {
      const result = await this.db.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { pk: tableKeys.userPk(userId), sk: tableKeys.tripSk(tripId) },
          UpdateExpression: 'SET #name = :name, revision = revision + :one, updatedAt = :now',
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

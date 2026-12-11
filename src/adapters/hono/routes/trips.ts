/**
 * Trip HTTP routes. Delegates all business logic to TripService.
 * Knows about HTTP (Hono, ETag) but nothing about DynamoDB. Route definitions: ../contract/trips.ts.
 */

import type { OpenAPIHono } from '@hono/zod-openapi'
import { badRequest, formatEtag, parseIfMatch } from '../http/errors.js'
import { decodeCursor } from '../../../domain/shared/Cursor.js'
import type { AuthVariables } from '../middleware/auth.js'
import type { TripService } from '../../../domain/trips/TripService.js'
import { createTrip, deleteTrip, getTrip, listTrips, renameTrip, replaceTrip } from '../contract/trips.js'

export type TripsApp = OpenAPIHono<{ Variables: AuthVariables }>

export function registerTripRoutes(app: TripsApp, service: TripService): void {
  app.openapi(listTrips, async (c) => {
    const { limit, cursor: rawCursor } = c.req.valid('query')
    const cursor = rawCursor === undefined ? undefined : decodeCursor(rawCursor) !== null ? rawCursor : null
    if (cursor === null) throw badRequest('cursor: invalid cursor')
    const page = await service.list({ userId: c.get('userId'), limit, cursor: cursor ?? undefined })
    return c.json({ items: page.items, nextCursor: page.nextCursor ?? null }, 200)
  })

  app.openapi(createTrip, async (c) => {
    const body = c.req.valid('json')
    const trip = await service.create({
      userId: c.get('userId'),
      input: { ...body, destinations: body.destinations ?? [] },
    })
    return c.json(trip, 201, { ETag: formatEtag(trip.revision), Location: `/v1/trips/${trip.id}` })
  })

  app.openapi(getTrip, async (c) => {
    const trip = await service.get({ userId: c.get('userId'), tripId: c.req.valid('param').id })
    return c.json(trip, 200, { ETag: formatEtag(trip.revision) })
  })

  app.openapi(replaceTrip, async (c) => {
    const ifMatchRaw = parseIfMatch(c.req.header('If-Match'))
    if (ifMatchRaw === 'invalid') throw badRequest('Malformed If-Match header')
    const trip = await service.replace({
      userId: c.get('userId'),
      tripId: c.req.valid('param').id,
      ifMatch: ifMatchRaw === 'missing' ? undefined : ifMatchRaw,
      input: c.req.valid('json'),
    })
    return c.json(trip, 200, { ETag: formatEtag(trip.revision) })
  })

  app.openapi(renameTrip, async (c) => {
    const ifMatchRaw = parseIfMatch(c.req.header('If-Match'))
    if (ifMatchRaw === 'invalid') throw badRequest('Malformed If-Match header')
    const trip = await service.rename({
      userId: c.get('userId'),
      tripId: c.req.valid('param').id,
      name: c.req.valid('json').name,
      ifMatch: ifMatchRaw === 'missing' ? undefined : ifMatchRaw,
    })
    return c.json(trip, 200, { ETag: formatEtag(trip.revision) })
  })

  app.openapi(deleteTrip, async (c) => {
    await service.delete({ userId: c.get('userId'), tripId: c.req.valid('param').id })
    return c.body(null, 204)
  })
}

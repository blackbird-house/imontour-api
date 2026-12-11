/**
 * Trip HTTP routes. Delegates all business logic to the trip use cases.
 * Knows about HTTP (Hono, ETag, If-Match) but nothing about DynamoDB. Route definitions: ../contract/trips.ts.
 */

import type { OpenAPIHono } from '@hono/zod-openapi'
import { badRequest, formatEtag, parseIfMatch } from '../http/errors.js'
import type { AuthVariables } from '../middleware/auth.js'
import type { TripUseCases } from '../../../application/trips/TripUseCases.js'
import { createTrip, deleteTrip, getTrip, listTrips, renameTrip, replaceTrip } from '../contract/trips.js'

export type TripsApp = OpenAPIHono<{ Variables: AuthVariables }>

export function registerTripRoutes(app: TripsApp, trips: TripUseCases): void {
  app.openapi(listTrips, async (c) => {
    const { limit, cursor } = c.req.valid('query')
    const page = await trips.listTrips.execute({ userId: c.get('userId'), limit, cursor })
    return c.json({ items: page.items, nextCursor: page.nextCursor ?? null }, 200)
  })

  app.openapi(createTrip, async (c) => {
    const body = c.req.valid('json')
    const trip = await trips.createTrip.execute({
      userId: c.get('userId'),
      input: { ...body, destinations: body.destinations ?? [] },
    })
    return c.json(trip, 201, { ETag: formatEtag(trip.revision), Location: `/v1/trips/${trip.id}` })
  })

  app.openapi(getTrip, async (c) => {
    const trip = await trips.getTrip.execute({ userId: c.get('userId'), tripId: c.req.valid('param').id })
    return c.json(trip, 200, { ETag: formatEtag(trip.revision) })
  })

  app.openapi(replaceTrip, async (c) => {
    const ifMatch = parseIfMatch(c.req.header('If-Match'))
    if (ifMatch === 'invalid') throw badRequest('Malformed If-Match header')
    const trip = await trips.replaceTrip.execute({
      userId: c.get('userId'),
      tripId: c.req.valid('param').id,
      expectedRevision: ifMatch === 'missing' ? undefined : ifMatch,
      input: c.req.valid('json'),
    })
    return c.json(trip, 200, { ETag: formatEtag(trip.revision) })
  })

  app.openapi(renameTrip, async (c) => {
    const ifMatch = parseIfMatch(c.req.header('If-Match'))
    if (ifMatch === 'invalid') throw badRequest('Malformed If-Match header')
    const trip = await trips.renameTrip.execute({
      userId: c.get('userId'),
      tripId: c.req.valid('param').id,
      name: c.req.valid('json').name,
      expectedRevision: ifMatch === 'missing' ? undefined : ifMatch,
    })
    return c.json(trip, 200, { ETag: formatEtag(trip.revision) })
  })

  app.openapi(deleteTrip, async (c) => {
    await trips.deleteTrip.execute({ userId: c.get('userId'), tripId: c.req.valid('param').id })
    return c.body(null, 204)
  })
}

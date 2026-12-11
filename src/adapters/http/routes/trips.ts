/**
 * Trip routes (the trips function). Delegates all business logic to the trip use cases; knows about HTTP
 * (ETag, If-Match) but nothing about DynamoDB. The operations are declared in ../contract/operations.ts.
 *
 * Each route runs: authentication, the 1 MB body limit (routes with a body), then query, path, header and body
 * validation in that order, the order the Phase 1 app validated in.
 */

import type { TripUseCases } from '../../../application/trips/TripUseCases.js'
import { withAuth, type Authenticator } from '../auth.js'
import { parseJsonBody, parseParams, parseQuery } from '../body.js'
import { createTripBodySchema, renameSchema, tripInputSchema } from '../contract/trip.js'
import { idParams, listQuery } from '../contract/operations.js'
import { badRequest } from '../errors.js'
import { header, type HttpEvent } from '../event.js'
import { formatEtag, parseIfMatch } from '../etag.js'
import { limitBody, type RouteTable } from '../handler.js'
import { json, noContent } from '../response.js'

export type TripRoutesDeps = { trips: TripUseCases; authenticate: Authenticator }

/** The revision If-Match names, undefined when absent; a malformed header is 400. */
function expectedRevision(event: HttpEvent): number | undefined {
  const ifMatch = parseIfMatch(header(event, 'if-match'))
  if (ifMatch === 'invalid') throw badRequest('Malformed If-Match header')
  return ifMatch === 'missing' ? undefined : ifMatch
}

export function tripRoutes({ trips, authenticate }: TripRoutesDeps): RouteTable {
  return {
    'GET /v1/trips': withAuth(authenticate, async (event, { userId }) => {
      const { limit, cursor } = parseQuery(event, listQuery)
      const page = await trips.listTrips.execute({ userId, limit, cursor })
      return json(200, { items: page.items, nextCursor: page.nextCursor ?? null })
    }),

    'POST /v1/trips': withAuth(
      authenticate,
      limitBody(async (event, { userId }) => {
        const body = parseJsonBody(event, createTripBodySchema)
        const trip = await trips.createTrip.execute({
          userId,
          input: { ...body, destinations: body.destinations ?? [] },
        })
        return json(201, trip, { etag: formatEtag(trip.revision), location: `/v1/trips/${trip.id}` })
      }),
    ),

    'GET /v1/trips/{id}': withAuth(authenticate, async (event, { userId }) => {
      const trip = await trips.getTrip.execute({ userId, tripId: parseParams(event, idParams).id })
      return json(200, trip, { etag: formatEtag(trip.revision) })
    }),

    'PUT /v1/trips/{id}': withAuth(
      authenticate,
      limitBody(async (event, { userId }) => {
        const { id } = parseParams(event, idParams)
        const input = parseJsonBody(event, tripInputSchema)
        const trip = await trips.replaceTrip.execute({
          userId,
          tripId: id,
          expectedRevision: expectedRevision(event),
          input,
        })
        return json(200, trip, { etag: formatEtag(trip.revision) })
      }),
    ),

    'PATCH /v1/trips/{id}': withAuth(
      authenticate,
      limitBody(async (event, { userId }) => {
        const { id } = parseParams(event, idParams)
        const { name } = parseJsonBody(event, renameSchema)
        const trip = await trips.renameTrip.execute({
          userId,
          tripId: id,
          name,
          expectedRevision: expectedRevision(event),
        })
        return json(200, trip, { etag: formatEtag(trip.revision) })
      }),
    ),

    'DELETE /v1/trips/{id}': withAuth(authenticate, async (event, { userId }) => {
      await trips.deleteTrip.execute({ userId, tripId: parseParams(event, idParams).id })
      return noContent()
    }),
  }
}

/**
 * `defineRoutes` turns a route table into one Lambda handler for API Gateway HTTP API.
 * It dispatches on `event.routeKey` (e.g. `GET /v1/trips/{id}`, exactly as declared in template.yaml),
 * maps thrown errors to JSON responses and echoes the request id.
 *
 * The body limit is per route (`limitBody`), as in the Phase 1 app: it applies to the routes that take a body
 * (POST, PUT, PATCH), after authentication, so an unauthenticated oversized request is a 401 and a DELETE
 * with a large body still reaches its route.
 */

import { assertBodySize, MAX_BODY_BYTES } from './body.js'
import { notFoundResponse, toErrorResponse } from './errors.js'
import { requestId as readRequestId, type HttpEvent } from './event.js'
import { withHeaders, type HttpResponse } from './response.js'

export type RouteContext = { requestId: string }

export type Route = (event: HttpEvent, ctx: RouteContext) => Promise<HttpResponse>

export type RouteTable = Record<string, Route>

export type HttpHandler = (event: HttpEvent) => Promise<HttpResponse>

const ROUTE_KEY = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|ANY) \/\S*$/

export function defineRoutes(routes: RouteTable): HttpHandler {
  for (const key of Object.keys(routes)) {
    if (!ROUTE_KEY.test(key)) throw new Error(`defineRoutes: invalid route key "${key}" (expected "METHOD /path")`)
  }
  const table = new Map(Object.entries(routes))

  return async (event) => {
    const requestId = readRequestId(event)
    let res: HttpResponse
    try {
      const route = table.get(event.routeKey)
      if (route) {
        res = await route(event, { requestId })
      } else {
        res = notFoundResponse()
      }
    } catch (err) {
      res = toErrorResponse(err, requestId)
    }
    return withHeaders(res, { 'x-request-id': requestId })
  }
}

/** Wraps a route so a body over `maxBytes` (1 MB by default) is a 413 before the route runs. */
export function limitBody<C extends RouteContext>(
  route: (event: HttpEvent, ctx: C) => Promise<HttpResponse>,
  maxBytes = MAX_BODY_BYTES,
): (event: HttpEvent, ctx: C) => Promise<HttpResponse> {
  return async (event, ctx) => {
    assertBodySize(event, maxBytes)
    return route(event, ctx)
  }
}

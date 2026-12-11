/**
 * The API Gateway HTTP API event (payload format 2.0) as the HTTP kit sees it, and small readers for it.
 * The JWT authorizer is optional: `sam local` does not run authorizers, so local events have none.
 */

import type { APIGatewayEventRequestContextV2, APIGatewayProxyEventV2WithRequestContext } from 'aws-lambda'

/** Claims API Gateway's JWT authorizer passes on. Booleans and numbers may arrive as strings. */
export type JwtClaims = Record<string, string | number | boolean | string[]>

export type HttpRequestContext = APIGatewayEventRequestContextV2 & {
  authorizer?: { jwt?: { claims?: JwtClaims; scopes?: string[] | null } }
}

export type HttpEvent = APIGatewayProxyEventV2WithRequestContext<HttpRequestContext>

/** A request header by name, case-insensitively (API Gateway lowercases them; tests and `sam local` may not). */
export function header(event: HttpEvent, name: string): string | undefined {
  const headers = event.headers ?? {}
  const exact = headers[name]
  if (exact !== undefined) return exact
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower) return value
  }
  return undefined
}

/** The request id API Gateway assigned; echoed as `x-request-id` and used in logs. */
export function requestId(event: HttpEvent): string {
  return event.requestContext.requestId
}

/** The authorizer's JWT claims, or undefined when the event has none. */
export function jwtClaims(event: HttpEvent): JwtClaims | undefined {
  return event.requestContext.authorizer?.jwt?.claims
}

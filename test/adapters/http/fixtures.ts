/**
 * Fake API Gateway HTTP API (payload 2.0) events for the HTTP kit tests.
 */
import type { HttpEvent, JwtClaims } from '../../../src/adapters/http/event.js'

export type FakeEventInit = {
  routeKey?: string
  headers?: Record<string, string>
  body?: string
  isBase64Encoded?: boolean
  pathParameters?: Record<string, string>
  queryStringParameters?: Record<string, string>
  requestId?: string
  /** Claims the JWT authorizer would pass on. Leave out for an event with no authorizer (sam local). */
  claims?: JwtClaims
}

export function fakeEvent(init: FakeEventInit = {}): HttpEvent {
  const routeKey = init.routeKey ?? 'GET /v1/ping'
  const [method = 'GET', path = '/'] = routeKey.split(' ')
  return {
    version: '2.0',
    routeKey,
    rawPath: path,
    rawQueryString: '',
    headers: init.headers ?? {},
    body: init.body,
    isBase64Encoded: init.isBase64Encoded ?? false,
    pathParameters: init.pathParameters,
    queryStringParameters: init.queryStringParameters,
    requestContext: {
      accountId: '123456789012',
      apiId: 'api',
      domainName: 'api.example.test',
      domainPrefix: 'api',
      http: { method, path, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'vitest' },
      requestId: init.requestId ?? 'req-123',
      routeKey,
      stage: '$default',
      time: '11/Dec/2026:12:00:00 +0000',
      timeEpoch: 1_797_000_000_000,
      ...(init.claims ? { authorizer: { jwt: { claims: init.claims, scopes: null } } } : {}),
    },
  }
}

/** A JSON request event. */
export function jsonEvent(routeKey: string, body: unknown, init: FakeEventInit = {}): HttpEvent {
  return fakeEvent({
    ...init,
    routeKey,
    headers: { 'content-type': 'application/json', ...init.headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

export function parseBody(res: { body?: string }): unknown {
  return JSON.parse(res.body ?? '')
}

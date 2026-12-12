import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildEvent, matchRoute, routesFromTemplate } from '../../scripts/lib/localRoutes.js'

const template = readFileSync('template.yaml', 'utf8')
const routes = routesFromTemplate(template)

describe('routesFromTemplate', () => {
  it('lists every HttpApi event of the template with the handler module that serves it', () => {
    expect(routes).toContainEqual({ method: 'GET', path: '/v1/health', handler: 'system' })
    expect(routes).toContainEqual({ method: 'POST', path: '/v1/admin/export', handler: 'admin' })
    expect(routes).toContainEqual({ method: 'GET', path: '/v1/trips/{id}', handler: 'trips' })
    expect(routes).toContainEqual({ method: 'PUT', path: '/v1/me/devices/{installId}', handler: 'users' })
  })

  it('skips functions with no HttpApi event (the Cognito triggers)', () => {
    expect(routes.some((r) => r.handler === 'authTriggers')).toBe(false)
  })

  it('has no duplicate routes', () => {
    const keys = routes.map((r) => `${r.method} ${r.path}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('matchRoute', () => {
  it('matches a literal path', () => {
    expect(matchRoute(routes, 'GET', '/v1/health')).toMatchObject({ route: { handler: 'system' }, params: {} })
  })

  it('captures path parameters, decoded', () => {
    const m = matchRoute(routes, 'GET', '/v1/trips/abc%20d')
    expect(m).toMatchObject({ route: { path: '/v1/trips/{id}' }, params: { id: 'abc d' } })
  })

  it('does not let a parameter swallow a slash', () => {
    expect(matchRoute(routes, 'GET', '/v1/trips/a/b')).toBeUndefined()
  })

  it('prefers a literal segment over a parameter', () => {
    expect(matchRoute(routes, 'POST', '/v1/me/devices/x/test')).toMatchObject({ route: { handler: 'users' } })
  })

  it('returns nothing for an unknown path or method', () => {
    expect(matchRoute(routes, 'GET', '/nope')).toBeUndefined()
    expect(matchRoute(routes, 'DELETE', '/v1/health')).toBeUndefined()
  })
})

describe('buildEvent', () => {
  const match = matchRoute(routes, 'POST', '/v1/trips')!
  const event = buildEvent(
    {
      method: 'POST',
      url: '/v1/trips?limit=2&limit=3&q=a%20b',
      headers: { 'Content-Type': 'application/json', Cookie: 'a=1' },
      body: Buffer.from('{"a":1}'),
    },
    match,
    'req-1',
  )

  it('is an API Gateway HTTP API payload 2.0 event with the route key of the template', () => {
    expect(event).toMatchObject({
      version: '2.0',
      routeKey: 'POST /v1/trips',
      rawPath: '/v1/trips',
      rawQueryString: 'limit=2&limit=3&q=a%20b',
      isBase64Encoded: false,
      body: '{"a":1}',
      requestContext: { requestId: 'req-1', http: { method: 'POST', path: '/v1/trips' } },
    })
  })

  it('lowercases header names and joins repeated query values with commas, as API Gateway does', () => {
    expect(event.headers['content-type']).toBe('application/json')
    expect(event.queryStringParameters).toEqual({ limit: '2,3', q: 'a b' })
    expect(event).not.toHaveProperty('pathParameters')
    expect(event.cookies).toEqual(['a=1'])
  })

  it('carries the path parameters and no authorizer (the handler verifies the bearer itself with APP_ENV=local)', () => {
    const m = matchRoute(routes, 'GET', '/v1/trips/t1')!
    const e = buildEvent({ method: 'GET', url: '/v1/trips/t1', headers: {}, body: Buffer.alloc(0) }, m, 'r')
    expect(e.pathParameters).toEqual({ id: 't1' })
    expect(e.body).toBeUndefined()
    expect(e.requestContext).not.toHaveProperty('authorizer')
  })
})

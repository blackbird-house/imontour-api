import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { createLocalServer, type LambdaHandler } from '../../scripts/lib/localServer.js'
import type { Route } from '../../scripts/lib/localRoutes.js'

const routes: Route[] = [
  { method: 'POST', path: '/v1/echo/{id}', handler: 'echo' },
  { method: 'GET', path: '/v1/boom', handler: 'boom' },
]
const handlers: Record<string, LambdaHandler> = {
  echo: async (event) => ({
    statusCode: 201,
    headers: { etag: '"1"' },
    cookies: ['a=1'],
    body: JSON.stringify({
      routeKey: event.routeKey,
      id: event.pathParameters?.id,
      body: event.body,
      q: event.rawQueryString,
    }),
  }),
  boom: async () => {
    throw new Error('handler blew up')
  },
}

let server: Server
async function start() {
  server = createLocalServer({ routes, loadHandler: async (name) => handlers[name]! })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
afterEach(() => new Promise((resolve) => server.close(resolve)))

describe('createLocalServer', () => {
  it('runs the handler for the route with an API Gateway event and relays status, headers, cookies and body', async () => {
    const base = await start()
    const res = await fetch(`${base}/v1/echo/x1?a=b`, {
      method: 'POST',
      body: '{"n":1}',
      headers: { 'content-type': 'application/json' },
    })
    expect(res.status).toBe(201)
    expect(res.headers.get('etag')).toBe('"1"')
    expect(res.headers.get('set-cookie')).toBe('a=1')
    expect(res.headers.get('x-request-id')).toBeTruthy()
    expect(await res.json()).toEqual({ routeKey: 'POST /v1/echo/{id}', id: 'x1', body: '{"n":1}', q: 'a=b' })
  })

  it('answers 404 for a route no function serves, like API Gateway', async () => {
    const base = await start()
    expect((await fetch(`${base}/nope`)).status).toBe(404)
    expect((await fetch(`${base}/v1/boom`, { method: 'POST' })).status).toBe(404)
  })

  it('answers 502 when the handler throws, and keeps serving', async () => {
    const base = await start()
    expect((await fetch(`${base}/v1/boom`)).status).toBe(502)
    expect((await fetch(`${base}/v1/echo/y`, { method: 'POST' })).status).toBe(201)
  })
})

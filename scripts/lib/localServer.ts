/** An HTTP server that turns requests into API Gateway events and runs the Lambda handlers in-process. */

import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from 'aws-lambda'
import { buildEvent, matchRoute, type Route } from './localRoutes.js'

export type LambdaHandler = (
  event: APIGatewayProxyEventV2,
  context: Context,
) => Promise<APIGatewayProxyStructuredResultV2>

export interface LocalServerOptions {
  routes: Route[]
  /** The handler for a `src/handlers/<name>.ts` module. Called per request, so the module should cache. */
  loadHandler: (name: string) => Promise<LambdaHandler>
}

const context = (requestId: string) => ({ awsRequestId: requestId, functionName: 'local' }) as unknown as Context

export function createLocalServer({ routes, loadHandler }: LocalServerOptions): Server {
  return createServer(async (req, res) => {
    const requestId = randomUUID()
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'x-request-id': requestId })
      res.end(JSON.stringify(body))
    }
    try {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)

      const method = req.method ?? 'GET'
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
      const match = matchRoute(routes, method, pathname)
      // API Gateway answers "Not Found" itself for a route no function serves.
      if (!match) return send(404, { message: 'Not Found' })

      const event = buildEvent(
        { method, url: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks) },
        match,
        requestId,
      )
      const handler = await loadHandler(match.route.handler)
      const result = await handler(event, context(requestId))

      const headers: Record<string, string | string[]> = {}
      for (const [name, value] of Object.entries(result.headers ?? {}))
        if (value !== undefined) headers[name] = String(value)
      if (!Object.keys(headers).some((n) => n.toLowerCase() === 'x-request-id')) headers['x-request-id'] = requestId
      if (result.cookies?.length) headers['set-cookie'] = result.cookies
      const body =
        result.body === undefined ? undefined : Buffer.from(result.body, result.isBase64Encoded ? 'base64' : 'utf8')
      if (body && !Object.keys(headers).some((n) => n.toLowerCase() === 'content-type'))
        headers['content-type'] = 'application/json'
      res.writeHead(result.statusCode ?? 200, headers)
      res.end(body)
    } catch (error) {
      console.error(error)
      send(502, { message: 'Internal server error' })
    }
  })
}

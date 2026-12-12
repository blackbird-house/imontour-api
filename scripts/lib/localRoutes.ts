/**
 * Routing for the local server (`scripts/local-server.ts`): the routes API Gateway would send to each
 * function come from the `HttpApi` events in `template.yaml`, and a request becomes the same payload 2.0
 * event API Gateway builds. `sam local` is not used because it only overrides environment variables the
 * template declares, and local mode needs ones it does not (`AWS_ENDPOINT_URL_DYNAMODB`, `AUTH_JWT_SECRET`).
 */

import type { APIGatewayProxyEventV2 } from 'aws-lambda'
import { parseTemplate } from './cfnYaml.js'

export interface Route {
  method: string
  /** As in the template, with `{name}` segments. */
  path: string
  /** The file under `src/handlers/` (without extension) that serves it, from the function's `Handler`. */
  handler: string
}

type FunctionResource = {
  Type: string
  Properties: {
    Handler?: string
    Events?: Record<string, { Type: string; Properties: { Method: string; Path: string } }>
  }
}

export function routesFromTemplate(templateText: string): Route[] {
  const routes: Route[] = []
  for (const resource of Object.values(parseTemplate(templateText).Resources ?? {}) as FunctionResource[]) {
    if (resource.Type !== 'AWS::Serverless::Function') continue
    const handler = /^src\/handlers\/([A-Za-z]+)\.handler$/.exec(resource.Properties.Handler ?? '')?.[1]
    if (!handler) continue
    for (const event of Object.values(resource.Properties.Events ?? {})) {
      if (event.Type !== 'HttpApi') continue
      routes.push({ method: event.Properties.Method.toUpperCase(), path: event.Properties.Path, handler })
    }
  }
  return routes
}

export interface RouteMatch {
  route: Route
  params: Record<string, string>
}

/** The route for a request, preferring literal segments over `{parameters}`. A parameter never spans a `/`. */
export function matchRoute(routes: Route[], method: string, pathname: string): RouteMatch | undefined {
  const parts = pathname.split('/')
  let best: (RouteMatch & { literals: number }) | undefined
  for (const route of routes) {
    if (route.method !== method.toUpperCase()) continue
    const pattern = route.path.split('/')
    if (pattern.length !== parts.length) continue
    const params: Record<string, string> = {}
    let literals = 0
    const ok = pattern.every((segment, i) => {
      const name = /^\{(.+)\}$/.exec(segment)?.[1]
      if (name) {
        if (!parts[i]) return false
        try {
          params[name] = decodeURIComponent(parts[i]!)
        } catch {
          return false
        }
        return true
      }
      if (segment !== parts[i]) return false
      literals++
      return true
    })
    if (ok && (!best || literals > best.literals)) best = { route, params, literals }
  }
  return best && { route: best.route, params: best.params }
}

export interface LocalRequest {
  method: string
  /** Path and query, as in the request line. */
  url: string
  headers: Record<string, string | string[] | undefined>
  body: Buffer
}

export function buildEvent(req: LocalRequest, match: RouteMatch, requestId: string): APIGatewayProxyEventV2 {
  const url = new URL(req.url, 'http://localhost')
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers[name.toLowerCase()] = Array.isArray(value) ? value.join(',') : value
  }
  const cookie = headers.cookie
  delete headers.cookie

  const query: Record<string, string> = {}
  for (const key of new Set(url.searchParams.keys())) query[key] = url.searchParams.getAll(key).join(',')
  const hasParams = Object.keys(match.params).length > 0
  const routeKey = `${match.route.method} ${match.route.path}`
  const now = Date.now()

  return {
    version: '2.0',
    routeKey,
    rawPath: url.pathname,
    rawQueryString: url.search.slice(1),
    ...(cookie ? { cookies: cookie.split(/;\s*/) } : {}),
    headers,
    ...(url.search ? { queryStringParameters: query } : {}),
    ...(hasParams ? { pathParameters: match.params } : {}),
    ...(req.body.length > 0 ? { body: req.body.toString('utf8') } : {}),
    isBase64Encoded: false,
    requestContext: {
      accountId: '000000000000',
      apiId: 'local',
      domainName: 'localhost',
      domainPrefix: 'local',
      http: {
        method: req.method.toUpperCase(),
        path: url.pathname,
        protocol: 'HTTP/1.1',
        sourceIp: '127.0.0.1',
        userAgent: String(req.headers['user-agent'] ?? ''),
      },
      requestId,
      routeKey,
      stage: '$default',
      time: new Date(now).toUTCString(),
      timeEpoch: now,
    },
  } as APIGatewayProxyEventV2
}

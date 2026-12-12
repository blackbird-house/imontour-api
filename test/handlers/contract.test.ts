/**
 * The three route lists agree: every route API Gateway sends to a function (template.yaml), every operation in
 * the published contract (operations.ts, plus the unpublished admin route) and every route a function's handler
 * serves (FUNCTION_ROUTES). A route in one and not another is either a 404 in production or an undocumented route.
 */
import { existsSync, readFileSync } from 'node:fs'
import { parse, type Tags } from 'yaml'
import { describe, expect, it } from 'vitest'
import { OPERATIONS, routeKey, UNPUBLISHED_ROUTE_KEYS } from '../../src/adapters/http/contract/operations.js'
import { FUNCTION_ROUTES, type Env } from '../../src/handlers/container.js'
import { FakeDynamo } from '../helpers/fakeDynamo.js'

// CloudFormation short-form tags (!Ref, !Sub, ...) parsed as plain values: enough to read the structure.
const cfnTags: Tags = ['Ref', 'Sub', 'GetAtt', 'If', 'FindInMap', 'Equals', 'Not', 'Select', 'Split', 'Join'].flatMap(
  (name) =>
    (['scalar', 'seq'] as const).map((collection) => ({
      tag: `!${name}`,
      collection: collection === 'seq' ? ('seq' as const) : undefined,
      resolve: (value: unknown) => ({ [name]: value }),
    })),
) as Tags

type Event = { Type: string; Properties: { Method: string; Path: string; Auth?: { Authorizer?: string } } }
type Resource = { Type: string; Properties: { Handler?: string; Events?: Record<string, Event> } }
const template = parse(readFileSync('template.yaml', 'utf8'), { customTags: cfnTags }) as {
  Resources: Record<string, Resource>
}

/** The HTTP API routes each function receives, from its HttpApi events. */
const templateRoutes: Record<string, string[]> = Object.fromEntries(
  Object.entries(template.Resources)
    .filter(([, r]) => r.Type === 'AWS::Serverless::Function')
    .map(([id, r]) => [
      id,
      Object.values(r.Properties.Events ?? {})
        .filter((e) => e.Type === 'HttpApi')
        .map((e) => `${e.Properties.Method.toUpperCase()} ${e.Properties.Path}`),
    ])
    .filter(([, routes]) => routes.length > 0),
)

const ENV: Env = {
  APP_ENV: 'dev',
  DYNAMODB_TABLE: 't',
  AUTH_ISSUER: 'https://issuer.example',
  AUTH_AUDIENCE: 'client',
  AUTH_JWKS_URL: 'https://issuer.example/jwks.json',
  SECRETS_PATH: '/imontour/dev/',
}

async function handlerRoutes(): Promise<Record<string, string[]>> {
  const options = { db: new FakeDynamo().client, secrets: { get: async () => ({}) } }
  const tables = await Promise.all(
    Object.entries(FUNCTION_ROUTES).map(async ([id, create]) => {
      const table = id === 'SystemFunction' ? await create(ENV, {}, options) : await create(ENV, options)
      return [id, Object.keys(table)] as const
    }),
  )
  return Object.fromEntries(tables)
}

const sorted = (keys: Iterable<string>) => [...keys].sort()

describe('route contract', () => {
  it('template.yaml sends each function exactly the routes its handler serves', async () => {
    const served = await handlerRoutes()
    expect(sorted(Object.keys(served))).toEqual(sorted(Object.keys(templateRoutes)))
    for (const [id, routes] of Object.entries(templateRoutes)) expect(sorted(served[id]!), id).toEqual(sorted(routes))
  })

  it('every template route is in operations.ts (or the unpublished list), and the other way round', () => {
    const inTemplate = Object.values(templateRoutes).flat()
    const inContract = [...OPERATIONS.map(routeKey), ...UNPUBLISHED_ROUTE_KEYS]
    expect(new Set(inTemplate).size).toBe(inTemplate.length)
    expect(new Set(inContract).size).toBe(inContract.length)
    expect(sorted(inContract)).toEqual(sorted(inTemplate))
  })

  it('exactly these routes are public (Authorizer: NONE), so no route goes public by accident', () => {
    const isPublic = (e: Event) => e.Type === 'HttpApi' && e.Properties.Auth?.Authorizer === 'NONE'
    const publicRoutes = Object.values(template.Resources)
      .filter((r) => r.Type === 'AWS::Serverless::Function')
      .flatMap((r) => Object.values(r.Properties.Events ?? {}).filter(isPublic))
      .map((e) => `${e.Properties.Method.toUpperCase()} ${e.Properties.Path}`)
    expect(sorted(publicRoutes)).toEqual([
      'GET /v1/config',
      'GET /v1/health',
      'POST /v1/admin/announcements',
      'POST /v1/admin/export',
    ])
  })

  it('points each function at an entry point that exists', () => {
    for (const id of Object.keys(templateRoutes)) {
      const handler = template.Resources[id]!.Properties.Handler!
      const [file, exported] = handler.split('.')
      expect(exported, id).toBe('handler')
      expect(existsSync(`${file}.ts`), handler).toBe(true)
    }
  })
})

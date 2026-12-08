import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { errorSchema } from '../../schemas/trip.js'
import type { RemoteConfigPort } from '../../domain/config/RemoteConfigPort.js'

const remoteConfigSchema = z.looseObject({
  schemaVersion: z.number().optional(),
  minimumSupportedVersion: z.string().optional(),
  recommendedVersion: z.string().optional(),
  flags: z.record(z.string(), z.object({ value: z.unknown(), rolloutPercent: z.number().optional() })).optional(),
}).openapi('RemoteConfig')

const cacheHeaders = z.object({
  ETag: z.string().openapi({ example: '"3f2a9c1d5e7b8a40"' }),
  'Cache-Control': z.string().openapi({ example: 'no-cache' }),
})

function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false
  return header.split(',').some((p) => { const t = p.trim(); return t === '*' || t.replace(/^W\//, '') === etag })
}

export function configRoute(port: RemoteConfigPort): OpenAPIHono {
  const app = new OpenAPIHono()
  app.openapi(createRoute({
    operationId: 'getConfig', method: 'get', path: '/config', tags: ['Config'], security: [],
    summary: 'Remote config (public)',
    request: { headers: z.object({ 'If-None-Match': z.string().optional() }) },
    responses: {
      200: { description: 'Config document.', headers: cacheHeaders, content: { 'application/json': { schema: remoteConfigSchema } } },
      304: { description: 'Not modified.', headers: cacheHeaders },
      500: { description: 'Server error.', content: { 'application/json': { schema: errorSchema } } },
    },
  }), async (c) => {
    const { body, etag } = await port.get()
    const headers = { ETag: etag, 'Cache-Control': 'no-cache' }
    if (matchesIfNoneMatch(c.req.header('If-None-Match'), etag)) {
      return c.body(null, 304, headers) as never
    }
    return c.json(body as z.infer<typeof remoteConfigSchema>, 200, headers)
  })
  return app
}

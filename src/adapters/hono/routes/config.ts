import { OpenAPIHono, type z } from '@hono/zod-openapi'
import type { RemoteConfigSource } from '../../../application/ports/RemoteConfigSource.js'
import { getConfig, type remoteConfigSchema } from '../contract/config.js'

function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false
  return header.split(',').some((p) => {
    const t = p.trim()
    return t === '*' || t.replace(/^W\//, '') === etag
  })
}

export function configRoute(port: RemoteConfigSource): OpenAPIHono {
  const app = new OpenAPIHono()
  app.openapi(getConfig, async (c) => {
    const { body, version } = await port.get()
    const etag = `"${version}"`
    const headers = { ETag: etag, 'Cache-Control': 'no-cache' }
    if (matchesIfNoneMatch(c.req.header('If-None-Match'), etag)) {
      return c.body(null, 304, headers) as never
    }
    return c.json(body as z.infer<typeof remoteConfigSchema>, 200, headers)
  })
  return app
}

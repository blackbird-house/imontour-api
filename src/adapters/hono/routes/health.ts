import { OpenAPIHono } from '@hono/zod-openapi'
import type { HealthCheck } from '../../../application/ports/HealthCheck.js'
import { getHealth } from '../contract/health.js'

const HEALTH_TIMEOUT_MS = 3000

export function healthRoute(health: HealthCheck, timeoutMs = HEALTH_TIMEOUT_MS): OpenAPIHono {
  const app = new OpenAPIHono()
  app.openapi(getHealth, async (c) => {
    const headers = { 'Cache-Control': 'no-store' }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        health.ping(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('ping timeout')), timeoutMs)
        }),
      ])
      return c.json({ status: 'ok' as const }, 200, headers)
    } catch (err) {
      console.error('health check failed:', err instanceof Error ? err.message : err)
      return c.json({ status: 'unavailable' as const }, 503, headers)
    } finally {
      clearTimeout(timer)
    }
  })
  return app
}

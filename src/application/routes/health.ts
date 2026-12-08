import { OpenAPIHono, createRoute, z } from '@hono/zod-openapi'
import { errorSchema } from '../../schemas/trip.js'
import type { HealthPort } from '../../domain/health/HealthPort.js'

const HEALTH_TIMEOUT_MS = 3000

const healthSchema = z.object({ status: z.enum(['ok', 'unavailable']) }).openapi('Health')
const noStore = z.object({ 'Cache-Control': z.string() })

export function healthRoute(health: HealthPort, timeoutMs = HEALTH_TIMEOUT_MS): OpenAPIHono {
  const app = new OpenAPIHono()
  app.openapi(createRoute({
    operationId: 'getHealth', method: 'get', path: '/health', tags: ['Health'], security: [],
    summary: 'Health check (public)',
    responses: {
      200: { description: 'OK.', headers: noStore, content: { 'application/json': { schema: healthSchema } } },
      500: { description: 'Server error.', content: { 'application/json': { schema: errorSchema } } },
      503: { description: 'Store unreachable.', headers: noStore, content: { 'application/json': { schema: healthSchema } } },
    },
  }), async (c) => {
    const headers = { 'Cache-Control': 'no-store' }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        health.ping(),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('ping timeout')), timeoutMs) }),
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

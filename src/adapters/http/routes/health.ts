/** GET /v1/health (the system function, public). Calls the HealthCheck port directly: there is no rule to put in a use case. */

import type { HealthCheck } from '../../../application/ports/HealthCheck.js'
import type { RouteTable } from '../handler.js'
import { json } from '../response.js'

const HEALTH_TIMEOUT_MS = 3000

export type HealthRoutesDeps = { health: HealthCheck; timeoutMs?: number }

export function healthRoutes({ health, timeoutMs = HEALTH_TIMEOUT_MS }: HealthRoutesDeps): RouteTable {
  return {
    'GET /v1/health': async () => {
      const headers = { 'cache-control': 'no-store' }
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          health.ping(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('ping timeout')), timeoutMs)
          }),
        ])
        return json(200, { status: 'ok' }, headers)
      } catch (err) {
        // The reason goes to the log only: the answer never says what failed.
        console.error('health check failed:', err instanceof Error ? err.message : err)
        return json(503, { status: 'unavailable' }, headers)
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

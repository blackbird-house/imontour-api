// OpenAPI contract for GET /v1/health: schemas and route definitions only, no handlers.
// The text here is what openapi.yaml publishes; keep it in step with the handlers.

import { createRoute, z } from '@hono/zod-openapi'
import { errorSchema } from '../../http/contract/trip.js'

export const healthSchema = z
  .object({ status: z.enum(['ok', 'unavailable']) })
  .openapi('Health', { description: 'Deliberately minimal: no versions, hosts or error details.' })

export const noStore = z.object({
  'Cache-Control': z.string().openapi({ description: 'Always `no-store`.', example: 'no-store' }),
})

export const getHealth = createRoute({
  operationId: 'getHealth',
  method: 'get',
  path: '/health',
  tags: ['Health'],
  security: [],
  summary: 'Health check (public)',
  description:
    'No authentication. Runs a trivial query against the database, so it is meant for uptime monitors ' +
    '(and as a cheap smoke test), not for clients to call on every launch.',
  responses: {
    200: {
      description: 'The API and its database are reachable.',
      headers: noStore,
      content: { 'application/json': { schema: healthSchema } },
    },
    503: {
      description: 'The database did not answer in time or failed.',
      headers: noStore,
      content: { 'application/json': { schema: healthSchema } },
    },
    500: {
      description: 'Unexpected server error.',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

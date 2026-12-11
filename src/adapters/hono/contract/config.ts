// OpenAPI contract for GET /v1/config: schemas and route definitions only, no handlers.
// The text here is what openapi.yaml publishes; keep it in step with the handlers.

import { createRoute, z } from '@hono/zod-openapi'
import { errorSchema } from '../../http/contract/trip.js'

/** Loose by design: the server never validates the document, clients fail open. */
export const remoteConfigSchema = z
  .looseObject({
    schemaVersion: z.number().optional(),
    minimumSupportedVersion: z.string().optional(),
    recommendedVersion: z.string().optional(),
    flags: z.record(z.string(), z.object({ value: z.unknown(), rolloutPercent: z.number().optional() })).optional(),
  })
  .openapi('RemoteConfig', {
    description:
      'Served verbatim from the config file and never validated server-side. Missing or ' +
      'malformed fields mean "no constraint"; clients fail open.',
  })

export const cacheHeaders = z.object({
  ETag: z.string().openapi({ description: 'Quoted content hash of the config.', example: '"3f2a9c1d5e7b8a40"' }),
  'Cache-Control': z
    .string()
    .openapi({ description: 'Always `no-cache`: revalidate with `If-None-Match`.', example: 'no-cache' }),
})

export const getConfig = createRoute({
  operationId: 'getConfig',
  method: 'get',
  path: '/config',
  tags: ['Config'],
  // Explicitly public: an empty list overrides any default security, and tells generators and linters it is intentional.
  security: [],
  summary: 'Remote config (public)',
  description: 'No authentication. Clients revalidate with `If-None-Match`.',
  request: {
    headers: z.object({
      'If-None-Match': z.string().optional().openapi({ description: 'Previously seen ETag.' }),
    }),
  },
  responses: {
    200: {
      description: 'The remote config document.',
      headers: cacheHeaders,
      content: { 'application/json': { schema: remoteConfigSchema } },
    },
    304: { description: 'Not modified; the ETag is unchanged.', headers: cacheHeaders },
    500: {
      description: 'Config file missing or unparsable.',
      content: { 'application/json': { schema: errorSchema } },
    },
  },
})

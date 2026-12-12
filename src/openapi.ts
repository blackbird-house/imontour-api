import { readFileSync } from 'node:fs'
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi'
import { stringify } from 'yaml'
import { OPERATIONS } from './adapters/http/contract/operations.js'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }

const DESCRIPTION =
  'REST API for Imontour trips. A trip is a document: it is read and replaced as a whole, ' +
  'with the revision as optimistic-concurrency token (ETag / If-Match). Trips and /v1/me require a ' +
  'JWT from the configured identity provider sent as a Bearer token; the first ' +
  'authenticated request creates the user. GET /v1/config and GET /v1/health are public. Clients must accept unknown ' +
  '`color`, `place.type` and `timing.mode` values, since new ones may be added without a version bump.'

/**
 * Builds the OpenAPI 3.1 document from the operations in the HTTP contract (src/adapters/http/contract/operations.ts).
 * No I/O besides package.json.
 */
export function buildOpenApiDocument(): object {
  const registry = new OpenAPIRegistry()
  registry.registerComponent('securitySchemes', 'bearerAuth', { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' })
  for (const operation of OPERATIONS) registry.registerPath(operation)

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: { title: 'Imontour API', version: pkg.version, description: DESCRIPTION },
    servers: [{ url: '/', description: 'Same origin' }],
  })
}

/**
 * Deterministic YAML serialization: 2-space indent, no line folding, no anchors or aliases
 * (shared objects are written out in full so every generator reads them), generation key order.
 */
export function formatOpenApiDocument(doc: object): string {
  const yaml = stringify(doc, { indent: 2, lineWidth: 0, aliasDuplicateObjects: false })
  // The marker lets release-please bump `info.version` here together with package.json.
  return yaml.replace(/^ {2}version: \S+$/m, '$& # x-release-please-version')
}

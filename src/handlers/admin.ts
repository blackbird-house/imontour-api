/**
 * AdminFunction entry point (template.yaml `Handler: src/handlers/admin.handler`): the operator data export.
 * Reads its API key from SSM at cold start. Wiring: ./container.ts.
 */

import { createAdminRoutes, lambdaHandler } from './container.js'

export const handler = lambdaHandler(() => createAdminRoutes(process.env))

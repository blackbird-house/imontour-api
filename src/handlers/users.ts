/**
 * UsersFunction entry point (template.yaml `Handler: src/handlers/users.handler`): /v1/me and the device routes.
 * Reads the Apple and APNs secrets from SSM at cold start. Wiring: ./container.ts.
 */

import { createUsersRoutes, lambdaHandler } from './container.js'

export const handler = lambdaHandler(() => createUsersRoutes(process.env))

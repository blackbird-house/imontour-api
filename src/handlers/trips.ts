/** TripsFunction entry point (template.yaml `Handler: src/handlers/trips.handler`). Wiring: ./container.ts. */

import { createTripsRoutes, lambdaHandler } from './container.js'

export const handler = lambdaHandler(() => createTripsRoutes(process.env))

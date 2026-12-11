/**
 * SystemFunction entry point (template.yaml `Handler: src/handlers/system.handler`): the public health check and
 * remote config. The config document is imported, so esbuild bundles it: the function has no file to read.
 * Wiring: ./container.ts.
 */

import remoteConfig from '../../config/remote-config.json' with { type: 'json' }
import { createSystemRoutes, lambdaHandler } from './container.js'

export const handler = lambdaHandler(() => createSystemRoutes(process.env, remoteConfig))

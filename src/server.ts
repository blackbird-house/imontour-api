import { serve } from '@hono/node-server'
import { createApp } from './application/App.js'
import { buildDeps } from './deps.js'
import { ConfigError, loadConfig } from './env.js'

async function main(): Promise<void> {
  const config = loadConfig(process.env)
  const app = createApp(buildDeps(config), { requestLog: config.appEnv === 'local' })
  const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
    console.log(`imontour-api listening on :${info.port} (${config.appEnv})`)
  })
  const shutdown = () => { server.close(() => process.exit(0)) }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((err: unknown) => {
  console.error(err instanceof ConfigError ? `ConfigError: ${err.message}` : err)
  process.exit(1)
})

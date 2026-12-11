import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadConfig, type AppEnv } from '../src/env.js'

function parse(name: string): Record<string, string> {
  const out: Record<string, string> = {}
  const file = fileURLToPath(new URL(`../env/${name}.env.example`, import.meta.url))
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim()
    if (t === '' || t.startsWith('#')) continue
    const eq = t.indexOf('=')
    expect(eq, `bad line: ${t}`).toBeGreaterThan(0)
    out[t.slice(0, eq)] = t.slice(eq + 1)
  }
  return out
}

/** Fills `<placeholders>` so the example can be loaded. */
const concrete = (raw: Record<string, string>) =>
  Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v.replace(/<[^>]*>/g, 'placeholder')]))

const names: AppEnv[] = ['local', 'dev', 'staging', 'prod']

describe.each(names)('env/%s.env.example', (name) => {
  const raw = parse(name)
  const config = loadConfig(concrete(raw))

  it('loads through loadConfig for its own environment', () => {
    expect(config.appEnv).toBe(name)
    expect(config.dynamoTable).toBe(`imontour-${name}`)
  })

  it('sets exactly the intended auth source', () => {
    if (name === 'local') {
      expect(config.auth.jwtSecret).toBeDefined()
      expect(config.auth.jwksUrl).toBeUndefined()
    } else {
      expect(config.auth.jwksUrl).toMatch(/^https:\/\/cognito-idp\.eu-north-1\.amazonaws\.com\//)
      expect(config.auth.jwtSecret).toBeUndefined()
    }
  })

  it('keeps secrets as placeholders', () => {
    for (const key of ['AUTH_JWT_SECRET', 'ADMIN_API_KEY', 'APPLE_PRIVATE_KEY']) {
      if (raw[key] !== undefined) expect(raw[key], key).toMatch(/^<[^>]+>$/)
    }
  })
})

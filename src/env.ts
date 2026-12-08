import { z } from 'zod'

export type AppEnv = 'local' | 'dev' | 'staging' | 'prod'
export type AuthConfig = {
  issuer: string
  audience: string
  jwksUrl?: string
  jwtSecret?: string
  localKeyFile?: string
}
/** Credentials for deleting the account at the identity provider (Supabase admin API). */
export type IdentityAdminConfig = { url: string; serviceKey: string }
/** Credentials for revoking the Sign in with Apple grant when an account is deleted. */
export type AppleRevokeConfig = { teamId: string; keyId: string; privateKey: string; clientId: string }
/**
 * Credentials for sending push notifications over APNs (token-based auth with a .p8 key), and the bundle ids
 * (APNs topics) devices may register with.
 */
export type ApnsEnvConfig = { teamId: string; keyId: string; privateKey: string; topics: string[] }
export type Config = {
  appEnv: AppEnv
  port: number
  databaseUrl: string
  dbSchema: string
  auth: AuthConfig
  identityAdmin?: IdentityAdminConfig
  /** Enables the operator-only /v1/admin routes. Absent: those routes do not exist. */
  adminApiKey?: string
  appleRevoke?: AppleRevokeConfig
  /** Absent: push is off. Devices can still register; the test-push route answers 503. */
  apns?: ApnsEnvConfig
  configFile: string
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', 'host.docker.internal'])

// Empty strings are treated as unset.
const optional = z.string().trim().min(1).optional()

const schema = z.object({
  APP_ENV: z.enum(['local', 'dev', 'staging', 'prod']),
  PORT: z.string().regex(/^\d+$/, 'must be an integer').default('3000'),
  DATABASE_URL: z.string().trim().min(1),
  DB_SCHEMA: z.string().trim().min(1).default('public'),
  AUTH_ISSUER: z.string().trim().min(1),
  AUTH_AUDIENCE: z.string().trim().min(1).default('authenticated'),
  AUTH_JWKS_URL: optional,
  AUTH_JWT_SECRET: optional,
  AUTH_LOCAL_KEY_FILE: optional,
  AUTH_ADMIN_URL: optional,
  AUTH_ADMIN_SERVICE_KEY: optional,
  APPLE_TEAM_ID: optional,
  APPLE_KEY_ID: optional,
  APPLE_PRIVATE_KEY: optional,
  APPLE_CLIENT_ID: optional,
  APNS_TEAM_ID: optional,
  APNS_KEY_ID: optional,
  APNS_PRIVATE_KEY: optional,
  APNS_TOPICS: optional,
  ADMIN_API_KEY: z.string().trim().min(32, 'must be at least 32 characters (e.g. `openssl rand -hex 32`)').optional(),
  CONFIG_FILE: z.string().trim().min(1).default('config/remote-config.json'),
})

function hostOf(databaseUrl: string): string {
  try {
    const host = new URL(databaseUrl).hostname.toLowerCase()
    return host.replace(/^\[|\]$/g, '')
  } catch {
    throw new ConfigError('DATABASE_URL is not a valid URL')
  }
}

/**
 * True for any host that resolves to this machine (or a Unix socket): loopback
 * names and addresses in all common spellings, the unspecified address, and an
 * empty host (`postgres:///db?host=/var/run/postgresql`).
 */
export function isLocalHost(rawHost: string): boolean {
  const host = rawHost.replace(/\.+$/, '')
  if (host === '') return true
  if (LOCAL_HOSTS.has(host) || host.endsWith('.localhost')) return true
  if (host === '::' || host === '0:0:0:0:0:0:0:1' || host === '0:0:0:0:0:0:0:0') return true
  if (/^127(\.\d+){0,3}$/.test(host)) return true // 127.0.0.0/8, including shorthand like 127.1
  if (/^::ffff:127(\.\d+){3}$/.test(host)) return true // IPv4-mapped loopback, dotted
  if (/^::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}$/.test(host)) return true // IPv4-mapped loopback, hex
  return false
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const normalized: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(env)) normalized[k] = v === '' ? undefined : v

  const parsed = schema.safeParse(normalized)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    const name = String(issue.path[0] ?? 'env')
    throw new ConfigError(`${name}: ${issue.message}`)
  }
  const e = parsed.data

  const port = Number.parseInt(e.PORT, 10)
  if (port < 0 || port > 65535) throw new ConfigError('PORT: must be between 0 and 65535')

  if (e.AUTH_JWKS_URL && e.AUTH_JWT_SECRET) {
    throw new ConfigError('AUTH_JWKS_URL and AUTH_JWT_SECRET are mutually exclusive; set only one')
  }
  if (e.AUTH_LOCAL_KEY_FILE && e.APP_ENV !== 'local') {
    throw new ConfigError('AUTH_LOCAL_KEY_FILE is only allowed when APP_ENV=local')
  }
  const hasAuth = e.AUTH_JWKS_URL || e.AUTH_JWT_SECRET || (e.APP_ENV === 'local' && e.AUTH_LOCAL_KEY_FILE)
  if (!hasAuth) {
    throw new ConfigError('AUTH_JWKS_URL or AUTH_JWT_SECRET is required (exactly one)')
  }

  if (Boolean(e.AUTH_ADMIN_URL) !== Boolean(e.AUTH_ADMIN_SERVICE_KEY)) {
    throw new ConfigError('AUTH_ADMIN_URL and AUTH_ADMIN_SERVICE_KEY must be set together')
  }

  const apple = [e.APPLE_TEAM_ID, e.APPLE_KEY_ID, e.APPLE_PRIVATE_KEY, e.APPLE_CLIENT_ID]
  if (apple.some(Boolean) && !apple.every(Boolean)) {
    throw new ConfigError('APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY and APPLE_CLIENT_ID must be set together')
  }

  const apns = [e.APNS_TEAM_ID, e.APNS_KEY_ID, e.APNS_PRIVATE_KEY, e.APNS_TOPICS]
  if (apns.some(Boolean) && !apns.every(Boolean)) {
    throw new ConfigError('APNS_TEAM_ID, APNS_KEY_ID, APNS_PRIVATE_KEY and APNS_TOPICS must be set together')
  }

  if (e.APP_ENV !== 'local' && isLocalHost(hostOf(e.DATABASE_URL))) {
    throw new ConfigError(`DATABASE_URL must not point at a local host when APP_ENV=${e.APP_ENV}`)
  }

  const auth: AuthConfig = { issuer: e.AUTH_ISSUER, audience: e.AUTH_AUDIENCE }
  if (e.AUTH_JWKS_URL) auth.jwksUrl = e.AUTH_JWKS_URL
  if (e.AUTH_JWT_SECRET) auth.jwtSecret = e.AUTH_JWT_SECRET
  if (e.AUTH_LOCAL_KEY_FILE) auth.localKeyFile = e.AUTH_LOCAL_KEY_FILE

  const config: Config = {
    appEnv: e.APP_ENV,
    port,
    databaseUrl: e.DATABASE_URL,
    dbSchema: e.DB_SCHEMA,
    auth,
    configFile: e.CONFIG_FILE,
  }
  if (e.AUTH_ADMIN_URL && e.AUTH_ADMIN_SERVICE_KEY) {
    config.identityAdmin = { url: e.AUTH_ADMIN_URL, serviceKey: e.AUTH_ADMIN_SERVICE_KEY }
  }
  if (e.APPLE_TEAM_ID && e.APPLE_KEY_ID && e.APPLE_PRIVATE_KEY && e.APPLE_CLIENT_ID) {
    config.appleRevoke = {
      teamId: e.APPLE_TEAM_ID,
      keyId: e.APPLE_KEY_ID,
      privateKey: e.APPLE_PRIVATE_KEY,
      clientId: e.APPLE_CLIENT_ID,
    }
  }
  const topics = (e.APNS_TOPICS ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
  if (e.APNS_TOPICS && topics.length === 0) throw new ConfigError('APNS_TOPICS: list at least one bundle id')
  if (e.APNS_TEAM_ID && e.APNS_KEY_ID && e.APNS_PRIVATE_KEY && e.APNS_TOPICS) {
    config.apns = {
      teamId: e.APNS_TEAM_ID,
      keyId: e.APNS_KEY_ID,
      privateKey: e.APNS_PRIVATE_KEY,
      topics,
    }
  }
  if (e.ADMIN_API_KEY) config.adminApiKey = e.ADMIN_API_KEY
  return config
}

/**
 * Guard for the Vercel entrypoint: a serverless deployment is never `local`
 * (that mode trusts local hosts and a local key file). Returns the config unchanged.
 */
export function assertVercelConfig(config: Config): Config {
  if (config.appEnv === 'local') {
    throw new ConfigError('APP_ENV=local is not allowed on Vercel; use dev, staging or prod')
  }
  return config
}

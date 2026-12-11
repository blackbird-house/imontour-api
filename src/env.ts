import { z } from 'zod'

export type AppEnv = 'local' | 'dev' | 'staging' | 'prod'

export type JwtAuthConfig = {
  issuer: string
  audience: string
  jwksUrl?: string
  jwtSecret?: string
}

export type AppleRevokeEnvConfig = {
  teamId: string
  keyId: string
  privateKey: string
  clientId: string
}

/**
 * Credentials for sending push notifications over APNs (token-based auth with a .p8 key), and the bundle ids
 * (APNs topics) devices may register with.
 */
export type ApnsEnvConfig = { teamId: string; keyId: string; privateKey: string; topics: string[] }

export type AppConfig = {
  appEnv: AppEnv
  port: number
  dynamoTable: string
  auth: JwtAuthConfig
  apple?: AppleRevokeEnvConfig
  adminApiKey?: string
  /** Absent: push is off. Devices can still register; the test-push route answers 503. */
  apns?: ApnsEnvConfig
  /** Cognito user pool whose user `DELETE /v1/me` deletes. Absent (local runs): nothing is deleted there. */
  userPoolId?: string
  configFile: string
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

const optional = z.string().trim().min(1).optional()

const schema = z.object({
  APP_ENV: z.enum(['local', 'dev', 'staging', 'prod']),
  PORT: z.string().regex(/^\d+$/).default('3000'),
  DYNAMODB_TABLE: z.string().trim().min(1),
  AUTH_ISSUER: z.string().trim().min(1),
  AUTH_AUDIENCE: z.string().trim().min(1),
  AUTH_JWKS_URL: optional,
  AUTH_JWT_SECRET: optional,
  APPLE_TEAM_ID: optional,
  APPLE_KEY_ID: optional,
  APPLE_PRIVATE_KEY: optional,
  APPLE_CLIENT_ID: optional,
  APNS_TEAM_ID: optional,
  APNS_KEY_ID: optional,
  APNS_PRIVATE_KEY: optional,
  APNS_TOPICS: optional,
  USER_POOL_ID: z
    .string()
    .trim()
    .regex(/^[a-z]{2}(-[a-z]+)+-\d+_[0-9A-Za-z]+$/, 'must be a Cognito user pool id like eu-north-1_AbC123')
    .optional(),
  ADMIN_API_KEY: z.string().trim().min(32, 'must be at least 32 characters (e.g. `openssl rand -hex 32`)').optional(),
  CONFIG_FILE: z.string().trim().min(1).default('config/remote-config.json'),
})

export function loadConfig(env: Record<string, string | undefined>): AppConfig {
  const normalized = Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v === '' ? undefined : v]))
  const parsed = schema.safeParse(normalized)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    throw new ConfigError(`${String(issue.path[0] ?? 'env')}: ${issue.message}`)
  }
  const e = parsed.data

  if (e.AUTH_JWKS_URL && e.AUTH_JWT_SECRET)
    throw new ConfigError('AUTH_JWKS_URL and AUTH_JWT_SECRET are mutually exclusive')
  if (!e.AUTH_JWKS_URL && !e.AUTH_JWT_SECRET) throw new ConfigError('AUTH_JWKS_URL or AUTH_JWT_SECRET is required')

  const apple = [e.APPLE_TEAM_ID, e.APPLE_KEY_ID, e.APPLE_PRIVATE_KEY, e.APPLE_CLIENT_ID]
  if (apple.some(Boolean) && !apple.every(Boolean)) throw new ConfigError('All APPLE_* vars must be set together')

  const apns = [e.APNS_TEAM_ID, e.APNS_KEY_ID, e.APNS_PRIVATE_KEY, e.APNS_TOPICS]
  if (apns.some(Boolean) && !apns.every(Boolean)) {
    throw new ConfigError('APNS_TEAM_ID, APNS_KEY_ID, APNS_PRIVATE_KEY and APNS_TOPICS must be set together')
  }
  const topics = (e.APNS_TOPICS ?? '')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean)
  if (e.APNS_TOPICS && topics.length === 0) throw new ConfigError('APNS_TOPICS: list at least one bundle id')

  const config: AppConfig = {
    appEnv: e.APP_ENV,
    port: Number.parseInt(e.PORT, 10),
    dynamoTable: e.DYNAMODB_TABLE,
    auth: { issuer: e.AUTH_ISSUER, audience: e.AUTH_AUDIENCE, jwksUrl: e.AUTH_JWKS_URL, jwtSecret: e.AUTH_JWT_SECRET },
    configFile: e.CONFIG_FILE,
  }
  if (e.APPLE_TEAM_ID)
    config.apple = {
      teamId: e.APPLE_TEAM_ID,
      keyId: e.APPLE_KEY_ID!,
      privateKey: e.APPLE_PRIVATE_KEY!,
      clientId: e.APPLE_CLIENT_ID!,
    }
  if (e.ADMIN_API_KEY) config.adminApiKey = e.ADMIN_API_KEY
  if (e.USER_POOL_ID) config.userPoolId = e.USER_POOL_ID
  if (e.APNS_TEAM_ID && e.APNS_KEY_ID && e.APNS_PRIVATE_KEY && topics.length > 0) {
    config.apns = { teamId: e.APNS_TEAM_ID, keyId: e.APNS_KEY_ID, privateKey: e.APNS_PRIVATE_KEY, topics }
  }
  return config
}

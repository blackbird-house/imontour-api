/**
 * The composition root: the only module that builds concrete adapters for the HTTP functions. Each Lambda entry
 * point (`trips.ts`, `users.ts`, `system.ts`, `admin.ts`, matching the `Handler:` paths in template.yaml) calls
 * one `create*Routes` once per cold start, through `lambdaHandler`, and serves every request with what it built.
 *
 * Configuration comes from the environment (`loadConfig`). Outside `APP_ENV=local`, the users and admin functions
 * read their secrets at cold start from SSM Parameter Store (SecureStrings under `SECRETS_PATH`, by exact name with
 * GetParameters, as their policies allow): CloudFormation cannot put SecureStrings into environment variables.
 * Locally the same settings come from environment variables (`APPLE_*`, `APNS_*`, `ADMIN_API_KEY`).
 */

import type { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider'
import { createIdentityProviderAdmin } from '../adapters/auth/CognitoIdentityProviderAdmin.js'
import { AppleIdTokenRevoker, NoopAppleTokenRevoker } from '../adapters/auth/AppleIdTokenRevoker.js'
import { JwtVerifier } from '../adapters/auth/JwtVerifier.js'
import { StaticRemoteConfigSource } from '../adapters/config/StaticRemoteConfigSource.js'
import { createDynamoClient, type DynamoDb } from '../adapters/dynamo/client.js'
import { DynamoDeviceRepository } from '../adapters/dynamo/DynamoDeviceRepository.js'
import { DynamoHealthCheck } from '../adapters/dynamo/DynamoHealthCheck.js'
import { DynamoIdentityRepository } from '../adapters/dynamo/DynamoIdentityRepository.js'
import { DynamoTripRepository } from '../adapters/dynamo/DynamoTripRepository.js'
import { DynamoUserExportReader } from '../adapters/dynamo/DynamoUserExportReader.js'
import { DynamoUserRepository } from '../adapters/dynamo/DynamoUserRepository.js'
import { createAuthenticator, type Authenticator } from '../adapters/http/auth.js'
import { internalErrorResponse } from '../adapters/http/errors.js'
import { defineRoutes, type HttpHandler, type RouteTable } from '../adapters/http/handler.js'
import { adminRoutes } from '../adapters/http/routes/admin.js'
import { configRoutes } from '../adapters/http/routes/config.js'
import { deviceRoutes, type PushConfig } from '../adapters/http/routes/devices.js'
import { healthRoutes } from '../adapters/http/routes/health.js'
import { meRoutes } from '../adapters/http/routes/me.js'
import { tripRoutes } from '../adapters/http/routes/trips.js'
import { createApnsSender } from '../adapters/push/ApnsSender.js'
import { SsmSecretSource } from '../adapters/ssm/SsmSecretSource.js'
import { randomIds } from '../adapters/system/randomIds.js'
import { systemClock } from '../adapters/system/systemClock.js'
import { ExportUserData } from '../application/admin/ExportUserData.js'
import type { Clock } from '../application/ports/Clock.js'
import type { IdGenerator } from '../application/ports/IdGenerator.js'
import type { PushSender } from '../application/ports/PushSender.js'
import type { SecretSource } from '../application/ports/SecretSource.js'
import { createTripUseCases } from '../application/trips/TripUseCases.js'
import { createUserUseCases } from '../application/users/UserUseCases.js'
import { ConfigError, loadConfig, type ApnsEnvConfig, type AppConfig } from '../env.js'

export type Env = Record<string, string | undefined>

/** Secrets the users function reads: SSM name under SECRETS_PATH → the environment variable it stands for. */
export const USERS_SECRETS = {
  'apple/team-id': 'APPLE_TEAM_ID',
  'apple/key-id': 'APPLE_KEY_ID',
  'apple/private-key': 'APPLE_PRIVATE_KEY',
  'apple/client-id': 'APPLE_CLIENT_ID',
  'apns/team-id': 'APNS_TEAM_ID',
  'apns/key-id': 'APNS_KEY_ID',
  'apns/private-key': 'APNS_PRIVATE_KEY',
  'apns/topics': 'APNS_TOPICS',
} as const

/** Secrets the admin function reads. */
export const ADMIN_SECRETS = { 'admin-api-key': 'ADMIN_API_KEY' } as const

/** `/imontour/<stage>/`: absolute, ends with a slash, no empty segments. */
const SECRETS_PATH = /^\/(?:[A-Za-z0-9_.-]+\/)+$/

/** Replaces the real adapters in tests. Everything left out is built from the environment. */
export type ContainerOptions = {
  db?: DynamoDb
  secrets?: SecretSource
  cognito?: CognitoIdentityProviderClient
  clock?: Clock
  ids?: IdGenerator
  /** Builds the APNs sender from its credentials (default: the HTTP/2 sender). */
  pushSender?: (config: ApnsEnvConfig) => PushSender
  /** Calls Apple's token endpoints (default: global fetch). */
  fetch?: typeof fetch
}

/**
 * The function's configuration: the environment, plus, outside `APP_ENV=local`, the given secrets read from
 * `SECRETS_PATH`. SSM is then the only source for them (an environment variable of the same name is ignored), and a
 * secret that does not exist leaves its feature off, exactly as an unset variable does locally.
 */
export async function loadFunctionConfig(
  env: Env,
  secretNames: Readonly<Record<string, string>> = {},
  secrets?: SecretSource,
): Promise<AppConfig> {
  const config = loadConfig(env)
  const names = Object.keys(secretNames)
  if (config.appEnv === 'local' || names.length === 0) return config

  const path = env.SECRETS_PATH?.trim() ?? ''
  if (!SECRETS_PATH.test(path)) throw new ConfigError('SECRETS_PATH: must be a parameter path like /imontour/dev/')
  const values = await (secrets ?? new SsmSecretSource()).get(names.map((name) => path + name))
  const fromSsm = Object.fromEntries(names.map((name) => [secretNames[name]!, values[path + name]]))
  return loadConfig({ ...env, ...fromSsm })
}

function dynamo(options: ContainerOptions): DynamoDb {
  return options.db ?? createDynamoClient()
}

/** Who is calling: the authorizer's claims, or locally the bearer token checked with JwtVerifier. */
function authenticatorFor(config: AppConfig, db: DynamoDb, options: ContainerOptions): Authenticator {
  return createAuthenticator({
    appEnv: config.appEnv,
    identityRepo: new DynamoIdentityRepository(db, config.dynamoTable, { clock: options.clock, ids: options.ids }),
    localVerifier: config.appEnv === 'local' ? new JwtVerifier(config.auth) : undefined,
  })
}

/** TripsFunction: GET/POST /v1/trips, GET/PUT/PATCH/DELETE /v1/trips/{id}. */
export async function createTripsRoutes(env: Env, options: ContainerOptions = {}): Promise<RouteTable> {
  const config = await loadFunctionConfig(env)
  const db = dynamo(options)
  const trips = createTripUseCases({
    trips: new DynamoTripRepository(db, config.dynamoTable),
    clock: options.clock ?? systemClock,
    ids: options.ids ?? randomIds,
  })
  return tripRoutes({ trips, authenticate: authenticatorFor(config, db, options) })
}

/** UsersFunction: GET/PATCH/DELETE /v1/me and the device routes. */
export async function createUsersRoutes(env: Env, options: ContainerOptions = {}): Promise<RouteTable> {
  const config = await loadFunctionConfig(env, USERS_SECRETS, options.secrets)
  const db = dynamo(options)
  const clock = options.clock ?? systemClock
  const authenticate = authenticatorFor(config, db, options)

  const users = createUserUseCases({
    users: new DynamoUserRepository(db, config.dynamoTable),
    // DELETE /v1/me also deletes the Cognito user (USER_POOL_ID comes from template.yaml; none locally).
    identityAdmin: createIdentityProviderAdmin(config.userPoolId, options.cognito),
    appleRevoker: config.apple ? new AppleIdTokenRevoker(config.apple, options.fetch) : new NoopAppleTokenRevoker(),
    clock,
  })
  const push: PushConfig = {
    sender: config.apns ? (options.pushSender ?? createApnsSender)(config.apns) : null,
    topics: config.apns?.topics ?? null,
    testRouteEnabled: config.appEnv !== 'prod',
  }
  const devices = new DynamoDeviceRepository(db, config.dynamoTable, clock)

  return {
    ...meRoutes({ users, authenticate }),
    ...deviceRoutes({ devices, push, clock, authenticate }),
  }
}

/** SystemFunction (public): GET /v1/health and GET /v1/config. `remoteConfig` is the bundled config document. */
export async function createSystemRoutes(
  env: Env,
  remoteConfig: unknown,
  options: ContainerOptions = {},
): Promise<RouteTable> {
  const config = await loadFunctionConfig(env)
  return {
    ...healthRoutes({ health: new DynamoHealthCheck(dynamo(options), config.dynamoTable) }),
    ...configRoutes({ remoteConfig: new StaticRemoteConfigSource(remoteConfig) }),
  }
}

/** AdminFunction: POST /v1/admin/export, with its own API key (404 without one). */
export async function createAdminRoutes(env: Env, options: ContainerOptions = {}): Promise<RouteTable> {
  const config = await loadFunctionConfig(env, ADMIN_SECRETS, options.secrets)
  const exportUserData = new ExportUserData(
    new DynamoUserExportReader(dynamo(options), config.dynamoTable),
    options.clock ?? systemClock,
  )
  return adminRoutes({ exportUserData, apiKey: config.adminApiKey })
}

/** Each HTTP function's route table, by its logical id in template.yaml (the contract test compares the two). */
export const FUNCTION_ROUTES = {
  TripsFunction: createTripsRoutes,
  UsersFunction: createUsersRoutes,
  SystemFunction: createSystemRoutes,
  AdminFunction: createAdminRoutes,
} as const

/**
 * A Lambda handler that builds its route table once, at cold start; see `coldStart`. Each entry point is one line:
 * `export const handler = lambdaHandler(() => createTripsRoutes(process.env))`.
 */
export function lambdaHandler(build: () => Promise<RouteTable>): HttpHandler {
  return coldStart(async () => defineRoutes(await build()))
}

/** After a failed build, the next one waits this long: a permanent failure (a bad SSM value, AccessDenied) must not call SSM on every request. */
export const COLD_START_RETRY_MS = 30_000

/**
 * A Lambda handler that builds its dependencies once, at cold start (the build starts when the module loads), and
 * serves every request with them. A failed build is logged and answers with the kit's JSON 500 (not API Gateway's
 * generic one). Requests in the next `retryMs` get that 500 without building again; after that the next request
 * builds again, so a passing SSM or network failure does not leave the instance broken.
 */
export function coldStart(
  build: () => Promise<HttpHandler>,
  options: { now?: () => number; retryMs?: number } = {},
): HttpHandler {
  const now = options.now ?? Date.now
  const retryMs = options.retryMs ?? COLD_START_RETRY_MS
  let ready: Promise<HttpHandler> | undefined
  let failedAt: number | undefined
  const start = (): Promise<HttpHandler> => {
    const attempt = build()
    attempt.catch((err: unknown) => {
      console.error('cold start failed:', err)
      if (ready === attempt) {
        ready = undefined
        failedAt = now()
      }
    })
    return attempt
  }
  ready = start()
  return async (event) => {
    if (!ready) {
      if (failedAt !== undefined && now() - failedAt < retryMs) return internalErrorResponse()
      ready = start()
    }
    let handler: HttpHandler
    try {
      handler = await ready
    } catch {
      return internalErrorResponse()
    }
    return handler(event)
  }
}

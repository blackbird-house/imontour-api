/**
 * Every HTTP route over in-memory adapters, for handler tests that need no AWS. The route tables are the ones
 * the Lambda functions serve (src/adapters/http/routes), joined into one handler; requests are API Gateway
 * HTTP API events. `as: '<subject>'` sends the claims API Gateway's JWT authorizer would pass on; leaving it out
 * is a request without a token (401, as the authorizer never runs locally in tests).
 */
import { randomUUID } from 'node:crypto'
import { ExportUserData } from '../../src/application/admin/ExportUserData.js'
import type { UserExport, UserExportReader } from '../../src/application/admin/UserExportReader.js'
import type { DeviceRepository } from '../../src/application/devices/DeviceRepository.js'
import type { AppleTokenRevoker } from '../../src/application/ports/AppleTokenRevoker.js'
import type { Clock } from '../../src/application/ports/Clock.js'
import type { HealthCheck } from '../../src/application/ports/HealthCheck.js'
import type { IdentityProviderAdmin } from '../../src/application/ports/IdentityProviderAdmin.js'
import type { IdentityVerifier } from '../../src/application/ports/IdentityVerifier.js'
import type { RemoteConfigSource } from '../../src/application/ports/RemoteConfigSource.js'
import { createTripUseCases } from '../../src/application/trips/TripUseCases.js'
import type { IdentityRepository } from '../../src/application/users/IdentityRepository.js'
import type { UserRepository } from '../../src/application/users/UserRepository.js'
import { createUserUseCases } from '../../src/application/users/UserUseCases.js'
import { MAX_DEVICES_PER_USER, type Device, type DeviceInput } from '../../src/domain/devices/Device.js'
import type { PushMessage, PushResult, PushTarget } from '../../src/domain/devices/Push.js'
import type { Identity, User } from '../../src/domain/users/User.js'
import { createAuthenticator, type Authenticator } from '../../src/adapters/http/auth.js'
import type { HttpEvent, JwtClaims } from '../../src/adapters/http/event.js'
import { defineRoutes, type HttpHandler } from '../../src/adapters/http/handler.js'
import type { HttpResponse } from '../../src/adapters/http/response.js'
import { DynamoAnnouncementStore } from '../../src/adapters/dynamo/DynamoAnnouncementStore.js'
import { adminRoutes } from '../../src/adapters/http/routes/admin.js'
import { configRoutes } from '../../src/adapters/http/routes/config.js'
import { deviceRoutes, type PushConfig } from '../../src/adapters/http/routes/devices.js'
import { healthRoutes } from '../../src/adapters/http/routes/health.js'
import { meRoutes } from '../../src/adapters/http/routes/me.js'
import { tripRoutes } from '../../src/adapters/http/routes/trips.js'
import { randomIds } from '../../src/adapters/system/randomIds.js'
import { systemClock } from '../../src/adapters/system/systemClock.js'
import { CreateAnnouncement } from '../../src/application/push/CreateAnnouncement.js'
import { FakeDynamo } from './fakeDynamo.js'
import { MemoryTripRepository } from './fakePorts.js'

export const TEST_PUSH_TOPIC = 'com.test.imontour'
export const TEST_PUSH_TOPIC_STAGING = 'com.test.imontour.staging'
export const TEST_ADMIN_KEY = 'k'.repeat(40)
const DEFAULT_ISSUER = 'test'

type StoredDevice = Device & { userId: string; installId: string }

/** Mirrors DynamoDeviceRepository's rules: one record per install, moved on re-register, 20 per user. */
export class MemoryDeviceRepository implements DeviceRepository {
  readonly byInstall = new Map<string, StoredDevice>()

  async upsert(userId: string, installId: string, input: DeviceInput): Promise<Device> {
    const now = new Date().toISOString()
    const previous = this.byInstall.get(installId)
    const record: StoredDevice = {
      ...input,
      lastActiveAt: new Date(input.lastActiveAt).toISOString(),
      userId,
      installId,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
    }
    this.byInstall.set(installId, record)
    const others = [...this.byInstall.values()]
      .filter((d) => d.userId === userId && d.installId !== installId)
      .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt) || b.updatedAt.localeCompare(a.updatedAt))
    for (const stale of others.slice(MAX_DEVICES_PER_USER - 1)) this.byInstall.delete(stale.installId)
    const { userId: _u, installId: _i, ...device } = record
    return device
  }

  async remove(userId: string, installId: string, ifToken?: string): Promise<void> {
    const d = this.byInstall.get(installId)
    if (d && d.userId === userId && (ifToken === undefined || d.apnsToken === ifToken)) this.byInstall.delete(installId)
  }

  async getPushTarget(userId: string, installId: string): Promise<PushTarget | null> {
    const d = this.byInstall.get(installId)
    return d && d.userId === userId ? { token: d.apnsToken, environment: d.apnsEnvironment, topic: d.bundleId } : null
  }

  async get(userId: string, installId: string): Promise<{ device: Device; target: PushTarget } | null> {
    const d = this.byInstall.get(installId)
    if (!d || d.userId !== userId) return null
    const { userId: _u, installId: _i, ...device } = d
    return { device, target: { token: d.apnsToken, environment: d.apnsEnvironment, topic: d.bundleId } }
  }
}

export type MemoryHandlersOptions = {
  /** The issuer the fake authorizer puts in every token's claims (default `test`). */
  issuer?: string
  /** Provider-side cleanup on account deletion (default: does nothing). */
  identityAdmin?: IdentityProviderAdmin
  /** Sign in with Apple revocation on account deletion (default: does nothing). */
  appleRevoker?: AppleTokenRevoker
  /** Push wiring (default: a fake sender, the two test topics, the test route on). */
  push?: Partial<PushConfig>
  clock?: Clock
  health?: HealthCheck
  remoteConfig?: RemoteConfigSource
  /** The admin export's API key (default TEST_ADMIN_KEY); null for none. */
  adminApiKey?: string | null
  /** Users the admin export finds, by lowercased email. */
  exports?: Map<string, UserExport[]>
  /**
   * Runs as `APP_ENV=local`: requests without claims are checked by this verifier from their bearer token
   * (the `sam local` path). Default: deployed, claims only.
   */
  verifier?: IdentityVerifier
}

export type RequestInit = {
  /** Sends the authorizer claims for this subject. */
  as?: string
  /** Extra claims (email, email_verified, ...). */
  claims?: JwtClaims
  /** A JSON body (sets content-type: application/json). */
  json?: unknown
  /** A raw body. */
  body?: string
  isBase64Encoded?: boolean
  headers?: Record<string, string>
  /** Path parameters, as API Gateway extracts them. Filled from `path` when left out. */
  pathParameters?: Record<string, string>
  query?: Record<string, string>
  requestId?: string
}

export type TestResponse = HttpResponse & {
  status: number
  json<T = Record<string, unknown>>(): T
  header(name: string): string | undefined
}

/** The route template a concrete path matches (`/v1/trips/abc` → `/v1/trips/{id}`), with its parameters. */
const TEMPLATES = [
  '/v1/trips/{id}',
  '/v1/me/devices/{installId}/test',
  '/v1/me/devices/{installId}',
  '/v1/trips',
  '/v1/me',
  '/v1/health',
  '/v1/config',
  '/v1/admin/export',
  '/v1/admin/announcements',
]

function matchPath(path: string): { template: string; params?: Record<string, string> } {
  const segments = path.split('/')
  for (const template of TEMPLATES) {
    const parts = template.split('/')
    if (parts.length !== segments.length) continue
    const params: Record<string, string> = {}
    if (
      parts.every((part, i) => {
        if (part.startsWith('{')) {
          params[part.slice(1, -1)] = decodeURIComponent(segments[i]!)
          return segments[i] !== ''
        }
        return part === segments[i]
      })
    ) {
      return { template, params: Object.keys(params).length > 0 ? params : undefined }
    }
  }
  return { template: path }
}

/** An API Gateway HTTP API (payload 2.0) event for `METHOD /concrete/path`. */
export function eventFor(method: string, path: string, init: RequestInit = {}, issuer = DEFAULT_ISSUER): HttpEvent {
  const { template, params } = matchPath(path)
  const routeKey = `${method} ${template}`
  const headers: Record<string, string> = {}
  let body = init.body
  if (init.json !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(init.json)
  }
  for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = v
  const claims = init.as === undefined ? undefined : { iss: issuer, sub: init.as, ...init.claims }
  return {
    version: '2.0',
    routeKey,
    rawPath: path,
    rawQueryString: new URLSearchParams(init.query).toString(),
    headers,
    body,
    isBase64Encoded: init.isBase64Encoded ?? false,
    pathParameters: init.pathParameters ?? params,
    queryStringParameters: init.query,
    requestContext: {
      accountId: '123456789012',
      apiId: 'api',
      domainName: 'api.example.test',
      domainPrefix: 'api',
      http: { method, path, protocol: 'HTTP/1.1', sourceIp: '127.0.0.1', userAgent: 'vitest' },
      requestId: init.requestId ?? 'req-test',
      routeKey,
      stage: '$default',
      time: '11/Dec/2026:12:00:00 +0000',
      timeEpoch: 1_797_000_000_000,
      ...(claims ? { authorizer: { jwt: { claims, scopes: null } } } : {}),
    },
  }
}

/** Wraps a handler's result with fetch-like helpers. */
export function toTestResponse(res: HttpResponse): TestResponse {
  return {
    ...res,
    status: res.statusCode,
    json<T>() {
      return JSON.parse(res.body ?? '') as T
    },
    header(name: string) {
      const lower = name.toLowerCase()
      return Object.entries(res.headers ?? {}).find(([k]) => k.toLowerCase() === lower)?.[1]
    },
  }
}

export function createMemoryHandlers(options: MemoryHandlersOptions = {}) {
  const ISSUER = options.issuer ?? DEFAULT_ISSUER
  const clock = options.clock ?? systemClock
  const users = new Map<string, User>()
  const identities = new Map<string, string>() // subject → userId
  const devices = new MemoryDeviceRepository()
  const announcements = new FakeDynamo()
  const trips = new MemoryTripRepository()

  const userRepo: UserRepository = {
    async get(id) {
      return users.get(id) ?? null
    },
    async update(id, patch, updatedAt) {
      const u = users.get(id)
      if (!u) return null
      const next = { ...u, ...patch, updatedAt: updatedAt.toISOString() }
      users.set(id, next)
      return next
    },
    async remove(id) {
      if (!users.delete(id)) return null
      const linked: Identity[] = []
      for (const [subject, uid] of identities) {
        if (uid === id) {
          identities.delete(subject)
          linked.push({ issuer: ISSUER, subject })
        }
      }
      for (const d of [...devices.byInstall.values()]) if (d.userId === id) devices.byInstall.delete(d.installId)
      for (const key of [...trips.trips.keys()]) if (key.startsWith(`${id}/`)) trips.trips.delete(key)
      return linked
    },
  }

  const identityRepo: IdentityRepository = {
    async resolveUserId({ subject, email }) {
      const known = identities.get(subject)
      if (known) return known
      const id = randomUUID()
      const now = new Date().toISOString()
      identities.set(subject, id)
      users.set(id, { id, displayName: null, email: email ?? null, locale: null, createdAt: now, updatedAt: now })
      return id
    },
  }

  // A fake APNs sender: records what it was asked to send and answers with `pushState.result` (or throws).
  const sent: { target: PushTarget; message: PushMessage }[] = []
  const pushState: { result: PushResult | 'throw' } = { result: { kind: 'delivered' } }
  const push: PushConfig = {
    sender: {
      async send(target, message) {
        sent.push({ target, message })
        if (pushState.result === 'throw') throw new Error('sender exploded')
        return pushState.result
      },
    },
    topics: [TEST_PUSH_TOPIC, TEST_PUSH_TOPIC_STAGING],
    testRouteEnabled: true,
    ...options.push,
  }

  const exports = options.exports ?? new Map<string, UserExport[]>()
  const exportReader: UserExportReader = {
    async findByEmail(email) {
      return exports.get(email.trim().toLowerCase()) ?? []
    },
  }

  const authenticate: Authenticator = createAuthenticator({
    appEnv: options.verifier ? 'local' : 'dev',
    identityRepo,
    localVerifier: options.verifier,
  })
  /** Users marked for reminder rescheduling, in order. */
  const rescheduled: string[] = []
  const tripUseCases = createTripUseCases({
    trips,
    clock,
    ids: randomIds,
    reschedule: { mark: async (userIds) => void rescheduled.push(...userIds) },
  })
  const userUseCases = createUserUseCases({
    users: userRepo,
    identityAdmin: options.identityAdmin ?? { async deleteIdentity() {} },
    appleRevoker: options.appleRevoker ?? { async revoke() {} },
    clock,
  })
  const unused = { get: () => Promise.reject(new Error('not used in this test')) }

  const handler: HttpHandler = defineRoutes({
    ...tripRoutes({ trips: tripUseCases, authenticate }),
    ...meRoutes({ users: userUseCases, authenticate }),
    ...deviceRoutes({ devices, push, clock, authenticate }),
    ...healthRoutes({ health: options.health ?? { ping: () => Promise.reject(new Error('not used')) } }),
    ...configRoutes({ remoteConfig: options.remoteConfig ?? (unused as RemoteConfigSource) }),
    ...adminRoutes({
      exportUserData: new ExportUserData(exportReader, clock),
      createAnnouncement: new CreateAnnouncement(
        new DynamoAnnouncementStore(announcements.client, 'table', clock),
        clock,
        randomIds,
      ),
      apiKey: options.adminApiKey === null ? undefined : (options.adminApiKey ?? TEST_ADMIN_KEY),
    }),
  })

  /** Sends `METHOD /path` through the handler, e.g. `request('PUT', '/v1/trips/<id>', { as: 'abc', json })`. */
  async function request(method: string, path: string, init: RequestInit = {}): Promise<TestResponse> {
    return toTestResponse(await handler(eventFor(method, path, init, ISSUER)))
  }

  /** Fetch-style: `call('/v1/trips?limit=2', { method: 'GET', as: 'abc' })`. */
  async function call(url: string, init: RequestInit & { method?: string } = {}): Promise<TestResponse> {
    const [path = '', queryString] = url.split('?')
    const query = queryString === undefined ? init.query : Object.fromEntries(new URLSearchParams(queryString))
    return request(init.method ?? 'GET', path, { ...init, query })
  }

  const userIdFor = (subject: string) => identityRepo.resolveUserId({ issuer: ISSUER, subject })

  return {
    handler,
    request,
    call,
    users,
    devices,
    /** The table behind the announcement route. */
    announcements,
    trips,
    sent,
    pushState,
    push,
    userIdFor,
    identityRepo,
    exports,
    rescheduled,
  }
}

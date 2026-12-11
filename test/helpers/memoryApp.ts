/**
 * The real Hono app over in-memory adapters, for route tests that need no database.
 * Tokens are `test:<subject>`; anything else is a 401.
 */
import { randomUUID } from 'node:crypto'
import { createApp, type AppDeps } from '../../src/adapters/hono/App.js'
import type { PushDeps } from '../../src/adapters/hono/routes/devices.js'
import type { AppleTokenRevoker } from '../../src/application/ports/AppleTokenRevoker.js'
import type { IdentityProviderAdmin } from '../../src/application/ports/IdentityProviderAdmin.js'
import { UnauthorizedError } from '../../src/application/ports/IdentityVerifier.js'
import { MAX_DEVICES_PER_USER, type Device, type DeviceInput } from '../../src/domain/devices/Device.js'
import type { DeviceRepository } from '../../src/application/devices/DeviceRepository.js'
import type { PushMessage, PushResult, PushTarget } from '../../src/domain/devices/Push.js'
import type { Identity, User } from '../../src/domain/users/User.js'
import type { UserRepository } from '../../src/application/users/UserRepository.js'
import { createUserUseCases } from '../../src/application/users/UserUseCases.js'
import { createTripUseCases } from '../../src/application/trips/TripUseCases.js'
import { randomIds } from '../../src/adapters/system/randomIds.js'
import { systemClock } from '../../src/adapters/system/systemClock.js'
import { MemoryTripRepository } from './fakePorts.js'

export const TEST_PUSH_TOPIC = 'com.test.imontour'
export const TEST_PUSH_TOPIC_STAGING = 'com.test.imontour.staging'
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
}

export type MemoryRequestInit = RequestInit & { as?: string; json?: unknown }

export type MemoryAppOptions = {
  /** The issuer the fake verifier puts on every identity (default `test`). */
  issuer?: string
  /** Provider-side cleanup on account deletion (default: does nothing). */
  identityAdmin?: IdentityProviderAdmin
  /** Sign in with Apple revocation on account deletion (default: does nothing). */
  appleRevoker?: AppleTokenRevoker
}

export function createMemoryApp(options: MemoryAppOptions = {}) {
  const ISSUER = options.issuer ?? DEFAULT_ISSUER
  const users = new Map<string, User>()
  const identities = new Map<string, string>() // subject → userId
  const devices = new MemoryDeviceRepository()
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
      return linked
    },
  }

  // A fake APNs sender: records what it was asked to send and answers with `pushState.result` (or throws).
  const sent: { target: PushTarget; message: PushMessage }[] = []
  const pushState: { result: PushResult | 'throw' } = { result: { kind: 'delivered' } }
  const push: PushDeps = {
    sender: {
      async send(target, message) {
        sent.push({ target, message })
        if (pushState.result === 'throw') throw new Error('sender exploded')
        return pushState.result
      },
    },
    topics: [TEST_PUSH_TOPIC, TEST_PUSH_TOPIC_STAGING],
    testRouteEnabled: true,
  }

  const unused = new Proxy({}, { get: () => () => Promise.reject(new Error('not used in this test')) }) as never
  const deps: AppDeps = {
    trips: createTripUseCases({ trips, clock: systemClock, ids: randomIds }),
    users: createUserUseCases({
      users: userRepo,
      identityAdmin: options.identityAdmin ?? { async deleteIdentity() {} },
      appleRevoker: options.appleRevoker ?? { async revoke() {} },
      clock: systemClock,
    }),
    exportUserData: unused,
    verifier: {
      async verify(token) {
        if (!token.startsWith('test:')) throw new UnauthorizedError()
        return { issuer: ISSUER, subject: token.slice('test:'.length) }
      },
    },
    identityRepo: {
      async resolveUserId({ subject }) {
        const known = identities.get(subject)
        if (known) return known
        const id = randomUUID()
        const now = new Date().toISOString()
        identities.set(subject, id)
        users.set(id, { id, displayName: null, email: null, locale: null, createdAt: now, updatedAt: now })
        return id
      },
    },
    health: unused,
    remoteConfig: unused,
    devices,
    push,
  }
  const app = createApp(deps)

  const tokenFor = async (subject: string) => `test:${subject}`
  const userIdFor = (subject: string) => deps.identityRepo.resolveUserId({ issuer: ISSUER, subject })

  async function request(path: string, init: MemoryRequestInit = {}): Promise<Response> {
    const { as, json, ...rest } = init
    const headers = new Headers(rest.headers)
    if (as !== undefined) headers.set('Authorization', `Bearer ${await tokenFor(as)}`)
    if (json !== undefined) headers.set('Content-Type', 'application/json')
    return app.request(path, { ...rest, headers, body: json === undefined ? rest.body : JSON.stringify(json) })
  }

  return { app, deps, devices, trips, tokenFor, userIdFor, request, sent, pushState }
}

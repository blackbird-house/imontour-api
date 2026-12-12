import type { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider'
import { PutCommand } from '@aws-sdk/lib-dynamodb'
import { SignJWT } from 'jose'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineRoutes, type HttpHandler } from '../../src/adapters/http/handler.js'
import type { SecretSource } from '../../src/application/ports/SecretSource.js'
import { ConfigError } from '../../src/env.js'
import {
  ADMIN_SECRETS,
  coldStart,
  createAdminRoutes,
  createPushTick,
  createSystemRoutes,
  createTripsRoutes,
  createUsersRoutes,
  loadFunctionConfig,
  PUSH_TICK_SECRETS,
  USERS_SECRETS,
  type ContainerOptions,
  type Env,
} from '../../src/handlers/container.js'
import { FakeDynamo } from '../helpers/fakeDynamo.js'
import { eventFor, toTestResponse, type RequestInit } from '../helpers/memoryHandlers.js'

afterEach(() => vi.restoreAllMocks())

const DEPLOYED: Env = {
  APP_ENV: 'dev',
  DYNAMODB_TABLE: 'imontour-dev',
  AUTH_ISSUER: 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_AbC123',
  AUTH_AUDIENCE: 'client-123',
  AUTH_JWKS_URL: 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_AbC123/.well-known/jwks.json',
  SECRETS_PATH: '/imontour/dev/',
}

const LOCAL: Env = {
  APP_ENV: 'local',
  DYNAMODB_TABLE: 'imontour-local',
  AUTH_ISSUER: 'imontour-local',
  AUTH_AUDIENCE: 'imontour-app',
  AUTH_JWT_SECRET: 'x'.repeat(32),
}

/** A SecretSource over a fixed map, recording the names asked for. */
function secretsOf(values: Record<string, string>) {
  const asked: string[][] = []
  const source: SecretSource = {
    async get(names) {
      asked.push([...names])
      return Object.fromEntries(names.filter((n) => n in values).map((n) => [n, values[n]!]))
    },
  }
  return { source, asked }
}

const failingSecrets: SecretSource = {
  get: () => Promise.reject(new Error('SSM must not be called')),
}

const call = (handler: HttpHandler, method: string, path: string, init: RequestInit = {}, issuer?: string) =>
  handler(eventFor(method, path, init, issuer)).then(toTestResponse)

describe('loadFunctionConfig', () => {
  it('reads nothing from SSM locally: the secrets come from environment variables', async () => {
    const config = await loadFunctionConfig({ ...LOCAL, ADMIN_API_KEY: 'a'.repeat(40) }, ADMIN_SECRETS, failingSecrets)
    expect(config.adminApiKey).toBe('a'.repeat(40))
  })

  it('reads nothing from SSM when the function has no secrets', async () => {
    await expect(loadFunctionConfig(DEPLOYED, {}, failingSecrets)).resolves.toMatchObject({ appEnv: 'dev' })
  })

  it('asks SSM for every secret by exact name under SECRETS_PATH and uses the values', async () => {
    const { source, asked } = secretsOf({
      '/imontour/dev/apple/team-id': 'TEAM',
      '/imontour/dev/apple/key-id': 'KEY',
      '/imontour/dev/apple/private-key': 'pem',
      '/imontour/dev/apple/client-id': 'com.x',
      '/imontour/dev/apns/team-id': 'TEAM',
      '/imontour/dev/apns/key-id': 'APNSKEY',
      '/imontour/dev/apns/private-key': 'pem',
      '/imontour/dev/apns/topics': 'com.x, com.x.staging',
    })
    const config = await loadFunctionConfig(DEPLOYED, USERS_SECRETS, source)
    expect(asked).toEqual([Object.keys(USERS_SECRETS).map((n) => `/imontour/dev/${n}`)])
    expect(config.apple).toMatchObject({ teamId: 'TEAM', keyId: 'KEY', clientId: 'com.x' })
    expect(config.apns).toMatchObject({ keyId: 'APNSKEY', topics: ['com.x', 'com.x.staging'] })
  })

  it('takes SSM as the only source deployed: an environment variable of the same name is ignored', async () => {
    const { source } = secretsOf({})
    const config = await loadFunctionConfig({ ...DEPLOYED, ADMIN_API_KEY: 'e'.repeat(40) }, ADMIN_SECRETS, source)
    expect(config.adminApiKey).toBeUndefined()
  })

  it('reads the admin key', async () => {
    const { source } = secretsOf({ '/imontour/dev/admin-api-key': 'k'.repeat(40) })
    expect((await loadFunctionConfig(DEPLOYED, ADMIN_SECRETS, source)).adminApiKey).toBe('k'.repeat(40))
  })

  it.each([undefined, '', 'imontour/dev/', '/imontour/dev', '/imontour//dev/', '/imontour/dev/*/'])(
    'refuses SECRETS_PATH %j',
    async (path) => {
      const env = { ...DEPLOYED, SECRETS_PATH: path }
      await expect(loadFunctionConfig(env, ADMIN_SECRETS, failingSecrets)).rejects.toThrow(ConfigError)
    },
  )

  it('fails on a partial secret set, as a partial set of variables does locally', async () => {
    const { source } = secretsOf({ '/imontour/dev/apple/team-id': 'TEAM' })
    await expect(loadFunctionConfig(DEPLOYED, USERS_SECRETS, source)).rejects.toThrow(
      'All APPLE_* vars must be set together',
    )
  })
})

describe('the function handlers over DynamoDB', () => {
  const db = () => new FakeDynamo()

  it('TripsFunction stores and lists trips', async () => {
    const fake = db()
    const handler = defineRoutes(await createTripsRoutes(DEPLOYED, { db: fake.client }))
    const created = await call(
      handler,
      'POST',
      '/v1/trips',
      { as: 'sub-1', json: { name: 'Japan' } },
      DEPLOYED.AUTH_ISSUER,
    )
    expect(created.status).toBe(201)
    expect(created.header('etag')).toBe('"1"')
    const list = await call(handler, 'GET', '/v1/trips', { as: 'sub-1' }, DEPLOYED.AUTH_ISSUER)
    expect(list.json<{ items: { name: string }[] }>().items.map((i) => i.name)).toEqual(['Japan'])
  })

  it('UsersFunction: DELETE /v1/me deletes the Cognito user', async () => {
    const sent: { name: string; input: unknown }[] = []
    const cognito = {
      async send(command: { constructor: { name: string }; input: unknown }) {
        sent.push({ name: command.constructor.name, input: command.input })
        return command.constructor.name === 'ListUsersCommand' ? { Users: [{ Username: 'apple_123' }] } : {}
      },
    } as unknown as CognitoIdentityProviderClient
    const env = { ...DEPLOYED, USER_POOL_ID: 'eu-north-1_AbC123' }
    const options: ContainerOptions = { db: db().client, secrets: secretsOf({}).source, cognito }
    const handler = defineRoutes(await createUsersRoutes(env, options))
    const sub = '6b1e2f0c-1a2b-4c3d-8e9f-0a1b2c3d4e5f'

    expect((await call(handler, 'GET', '/v1/me', { as: sub }, DEPLOYED.AUTH_ISSUER)).status).toBe(200)
    expect((await call(handler, 'DELETE', '/v1/me', { as: sub }, DEPLOYED.AUTH_ISSUER)).status).toBe(204)
    expect(sent).toEqual([
      {
        name: 'ListUsersCommand',
        input: { UserPoolId: 'eu-north-1_AbC123', Filter: `sub = "${sub}"`, Limit: 1 },
      },
      { name: 'AdminDeleteUserCommand', input: { UserPoolId: 'eu-north-1_AbC123', Username: 'apple_123' } },
    ])
  })

  it('UsersFunction: the test push route is off in prod and push is unavailable without APNs secrets', async () => {
    const options: ContainerOptions = { db: db().client, secrets: secretsOf({}).source }
    const dev = defineRoutes(await createUsersRoutes(DEPLOYED, options))
    const prod = defineRoutes(await createUsersRoutes({ ...DEPLOYED, APP_ENV: 'prod' }, options))
    const device = '/v1/me/devices/0e7c5c58-8f2b-4b8e-9d0a-6a3b1c2d3e4f'
    const registration = {
      bundleId: 'com.test.imontour',
      apnsToken: 'a1b2c3d4',
      apnsEnvironment: 'development',
      platform: 'ios',
      appVersion: '0.7.0',
      locale: 'en-GB',
      timeZone: 'Europe/London',
      lastActiveAt: '2026-12-01T09:30:00Z',
      preferences: {
        tripReminders: true,
        tripStartLeadDays: 3,
        announcements: false,
        localReminderTripId: null,
        localRemindersSyncedAt: null,
      },
    }
    const put = await call(dev, 'PUT', device, { as: 's', json: registration }, DEPLOYED.AUTH_ISSUER)
    expect(put.status).toBe(200)
    const path = `${device}/test`
    expect((await call(dev, 'POST', path, { as: 's' }, DEPLOYED.AUTH_ISSUER)).status).toBe(503)
    expect((await call(prod, 'POST', path, { as: 's' }, DEPLOYED.AUTH_ISSUER)).status).toBe(404)
  })

  it('SystemFunction serves the bundled config document and checks the table for health', async () => {
    const fake = db()
    const handler = defineRoutes(await createSystemRoutes(DEPLOYED, { flags: { a: true } }, { db: fake.client }))
    const config = await call(handler, 'GET', '/v1/config')
    expect(config.json()).toEqual({ flags: { a: true } })
    expect(config.header('etag')).toMatch(/^"[0-9a-f]{16}"$/)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const health = await call(handler, 'GET', '/v1/health')
    expect([200, 503]).toContain(health.status)
    expect(fake.sent.map((c) => c.name)).toContain('DescribeTableCommand')
  })

  it('AdminFunction answers 404 without a key in SSM, and checks the key when there is one', async () => {
    const none = defineRoutes(await createAdminRoutes(DEPLOYED, { db: db().client, secrets: secretsOf({}).source }))
    expect((await call(none, 'POST', '/v1/admin/export', { json: { email: 'a@b.co' } })).status).toBe(404)
    const key = 'k'.repeat(40)
    const secrets = secretsOf({ '/imontour/dev/admin-api-key': key }).source
    const withKey = defineRoutes(await createAdminRoutes(DEPLOYED, { db: db().client, secrets }))
    const wrong = await call(withKey, 'POST', '/v1/admin/export', {
      headers: { Authorization: 'Bearer nope' },
      json: { email: 'a@b.co' },
    })
    expect(wrong.status).toBe(401)
  })
})

describe('APP_ENV=local: the handler checks the bearer token itself', () => {
  const sign = (claims: Record<string, unknown>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(LOCAL.AUTH_ISSUER!)
      .setSubject('local-user')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(LOCAL.AUTH_JWT_SECRET))

  it('accepts an ID token (aud) and an access token (client_id), and refuses another audience', async () => {
    const handler = defineRoutes(await createTripsRoutes(LOCAL, { db: new FakeDynamo().client }))
    const get = async (token: string) =>
      (await call(handler, 'GET', '/v1/trips', { headers: { Authorization: `Bearer ${token}` } })).status
    expect(await get(await sign({ aud: LOCAL.AUTH_AUDIENCE }))).toBe(200)
    expect(await get(await sign({ client_id: LOCAL.AUTH_AUDIENCE, token_use: 'access' }))).toBe(200)
    expect(await get(await sign({ client_id: 'someone-else' }))).toBe(401)
  })

  it('does not check tokens itself when deployed: without authorizer claims it is 401', async () => {
    const handler = defineRoutes(await createTripsRoutes(DEPLOYED, { db: new FakeDynamo().client }))
    const token = await sign({ aud: LOCAL.AUTH_AUDIENCE })
    const res = await call(handler, 'GET', '/v1/trips', { headers: { Authorization: `Bearer ${token}` } })
    expect(res.status).toBe(401)
  })
})

describe('coldStart', () => {
  const ok: HttpHandler = async () => ({ statusCode: 200, headers: {}, body: 'ok' })

  it('builds once, when the module loads, and reuses the result', async () => {
    const build = vi.fn(async () => ok)
    const handler = coldStart(build)
    expect(build).toHaveBeenCalledOnce()
    await handler(eventFor('GET', '/v1/health'))
    await handler(eventFor('GET', '/v1/health'))
    expect(build).toHaveBeenCalledOnce()
  })

  it('logs a failed build and answers with the JSON 500 body, not a thrown error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const handler = coldStart(async () => Promise.reject(new Error('ssm down')))
    const res = await handler(eventFor('GET', '/v1/health'))
    expect(res.statusCode).toBe(500)
    expect(JSON.parse(res.body ?? '')).toEqual({ error: { code: 'internal', message: 'Internal server error' } })
    expect(error).toHaveBeenCalledWith('cold start failed:', expect.any(Error))
  })

  it('does not build again within the retry window, then builds again and recovers', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let t = 1_000
    const build = vi.fn<() => Promise<HttpHandler>>().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(ok)
    const handler = coldStart(build, { now: () => t, retryMs: 30_000 })
    expect((await handler(eventFor('GET', '/v1/health'))).statusCode).toBe(500)
    t += 29_999
    expect((await handler(eventFor('GET', '/v1/health'))).statusCode).toBe(500)
    expect(build).toHaveBeenCalledTimes(1)
    t += 1
    expect((await handler(eventFor('GET', '/v1/health'))).statusCode).toBe(200)
    expect(build).toHaveBeenCalledTimes(2)
  })

  it('keeps failing at the same pace while the build keeps failing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let t = 0
    const build = vi.fn<() => Promise<HttpHandler>>().mockRejectedValue(new Error('denied'))
    const handler = coldStart(build, { now: () => t, retryMs: 30_000 })
    await handler(eventFor('GET', '/v1/health'))
    t += 30_000
    expect((await handler(eventFor('GET', '/v1/health'))).statusCode).toBe(500)
    t += 10_000
    await handler(eventFor('GET', '/v1/health'))
    expect(build).toHaveBeenCalledTimes(2)
  })
})

describe('createPushTick', () => {
  const TICK_ENV = { ...LOCAL, TICK_READ_UNITS_PER_SECOND: '2.5', TICK_WRITE_UNITS_PER_SECOND: '2.5' }

  it('refuses to start without its capacity rates', async () => {
    await expect(createPushTick(LOCAL, { db: new FakeDynamo().client })).rejects.toThrow(ConfigError)
    await expect(
      createPushTick({ ...TICK_ENV, TICK_WRITE_UNITS_PER_SECOND: '0' }, { db: new FakeDynamo().client }),
    ).rejects.toThrow(/TICK_WRITE_UNITS_PER_SECOND/)
  })

  it('keeps the ledger and sends nothing without APNs credentials', async () => {
    const fake = new FakeDynamo()
    const tick = await createPushTick(TICK_ENV, { db: fake.client })
    await fake.client.send(
      new PutCommand({
        TableName: 'imontour-local',
        Item: { pk: 'RESCHEDULE', sk: 'USER#u1', userId: 'u1', markedAt: 'm' },
      }),
    )
    const report = await tick()
    expect(report.send).toBeNull()
    expect(report.reschedule).toMatchObject({ users: 1, finished: true })
    expect(fake.all().filter((i) => i.pk === 'RESCHEDULE')).toEqual([])
  })

  it('reads only the APNs secrets when deployed', async () => {
    const { source, asked } = secretsOf({})
    await createPushTick(
      { ...DEPLOYED, TICK_READ_UNITS_PER_SECOND: '2.5', TICK_WRITE_UNITS_PER_SECOND: '2.5' },
      {
        db: new FakeDynamo().client,
        secrets: source,
      },
    )
    expect(asked.flat().sort()).toEqual(
      Object.keys(PUSH_TICK_SECRETS)
        .map((k) => `/imontour/dev/${k}`)
        .sort(),
    )
  })
})

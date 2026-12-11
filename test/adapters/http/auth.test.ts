import { describe, expect, it, vi } from 'vitest'
import { createAuthenticator, identityFromClaims, withAuth } from '../../../src/adapters/http/auth.js'
import { defineRoutes } from '../../../src/adapters/http/handler.js'
import { json } from '../../../src/adapters/http/response.js'
import type { IdentityVerifier } from '../../../src/application/ports/IdentityVerifier.js'
import { JwtVerifier } from '../../../src/adapters/auth/JwtVerifier.js'
import { UnauthorizedError } from '../../../src/application/ports/IdentityVerifier.js'
import type { AppEnv } from '../../../src/env.js'
import type { IdentityRepository } from '../../../src/application/users/IdentityRepository.js'
import type { Identity } from '../../../src/domain/users/User.js'
import { SignJWT } from 'jose'
import { fakeEvent, parseBody } from './fixtures.js'

const ISSUER = 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_Test'
const SECRET = 'local-test-secret-at-least-32-bytes-long!'

function fakeIdentityRepo() {
  const seen: Identity[] = []
  const repo: IdentityRepository = {
    async resolveUserId(identity) {
      seen.push(identity)
      return `user-for-${identity.issuer}|${identity.subject}`
    },
  }
  return { repo, seen }
}

function spyVerifier(identity: Identity = { issuer: 'local', subject: 'alice' }) {
  const verify = vi.fn(async (_token: string) => identity)
  const verifier: IdentityVerifier = { verify }
  return { verifier, verify }
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p
  } catch (err) {
    return err
  }
  throw new Error('expected a rejection')
}

describe('identityFromClaims', () => {
  it('reads iss and sub', () => {
    expect(identityFromClaims({ iss: ISSUER, sub: 'abc' })).toEqual({ issuer: ISSUER, subject: 'abc' })
  })

  it('keeps the email only when verified (API Gateway passes booleans as strings)', () => {
    expect(identityFromClaims({ iss: ISSUER, sub: 'a', email: 'a@x.test', email_verified: 'true' })).toEqual({
      issuer: ISSUER,
      subject: 'a',
      email: 'a@x.test',
    })
    expect(identityFromClaims({ iss: ISSUER, sub: 'a', email: 'a@x.test', email_verified: true })).toMatchObject({
      email: 'a@x.test',
    })
    expect(
      identityFromClaims({ iss: ISSUER, sub: 'a', email: 'a@x.test', email_verified: 'false' }),
    ).not.toHaveProperty('email')
    expect(identityFromClaims({ iss: ISSUER, sub: 'a', email: 'a@x.test' })).not.toHaveProperty('email')
  })

  it.each([
    ['no sub', { iss: ISSUER }],
    ['no iss', { sub: 'a' }],
    ['empty sub', { iss: ISSUER, sub: '' }],
    ['sub too long', { iss: ISSUER, sub: 'x'.repeat(256) }],
    ['non-string sub', { iss: ISSUER, sub: 5 }],
  ])('rejects claims with %s', (_name, claims) => {
    expect(() => identityFromClaims(claims)).toThrow(UnauthorizedError)
  })
})

describe('createAuthenticator: authorizer claims (every environment)', () => {
  it.each<AppEnv>(['local', 'dev', 'staging', 'prod'])('%s: resolves userId from the claims', async (appEnv) => {
    const { repo, seen } = fakeIdentityRepo()
    const { verifier, verify } = spyVerifier()
    const authenticate = createAuthenticator({ appEnv, identityRepo: repo, localVerifier: verifier })
    const userId = await authenticate(fakeEvent({ claims: { iss: ISSUER, sub: 'abc' } }))
    expect(userId).toBe(`user-for-${ISSUER}|abc`)
    expect(seen).toEqual([{ issuer: ISSUER, subject: 'abc' }])
    expect(verify).not.toHaveBeenCalled()
  })
})

describe('createAuthenticator: no fallback outside local', () => {
  it.each<AppEnv>(['dev', 'staging', 'prod'])(
    '%s: an event without authorizer claims is 401, even with a valid bearer, and the verifier is never called',
    async (appEnv) => {
      const { repo, seen } = fakeIdentityRepo()
      const { verifier, verify } = spyVerifier()
      const authenticate = createAuthenticator({ appEnv, identityRepo: repo, localVerifier: verifier })
      const err = await rejection(authenticate(fakeEvent({ headers: { authorization: 'Bearer good-token' } })))
      expect(err).toBeInstanceOf(UnauthorizedError)
      expect(verify).not.toHaveBeenCalled()
      expect(seen).toEqual([])
    },
  )
})

describe('createAuthenticator: local fallback', () => {
  it('verifies the bearer with the verifier when there are no claims', async () => {
    const { repo } = fakeIdentityRepo()
    const { verifier, verify } = spyVerifier({ issuer: 'local', subject: 'alice' })
    const authenticate = createAuthenticator({ appEnv: 'local', identityRepo: repo, localVerifier: verifier })
    const userId = await authenticate(fakeEvent({ headers: { Authorization: 'Bearer tok-1' } }))
    expect(verify).toHaveBeenCalledWith('tok-1')
    expect(userId).toBe('user-for-local|alice')
  })

  it.each([
    ['no header', {}],
    ['not bearer', { authorization: 'Basic abc' }],
    ['empty token', { authorization: 'Bearer ' }],
    ['extra parts', { authorization: 'Bearer a b' }],
  ])('answers %s with 401', async (_name, headers) => {
    const { repo } = fakeIdentityRepo()
    const { verifier, verify } = spyVerifier()
    const authenticate = createAuthenticator({ appEnv: 'local', identityRepo: repo, localVerifier: verifier })
    expect(await rejection(authenticate(fakeEvent({ headers })))).toBeInstanceOf(UnauthorizedError)
    expect(verify).not.toHaveBeenCalled()
  })

  it('is 401 when local has no verifier', async () => {
    const { repo } = fakeIdentityRepo()
    const authenticate = createAuthenticator({ appEnv: 'local', identityRepo: repo })
    expect(await rejection(authenticate(fakeEvent({ headers: { authorization: 'Bearer x' } })))).toBeInstanceOf(
      UnauthorizedError,
    )
  })

  it('works end to end with the real JwtVerifier and an HS256 token (`npm run token`)', async () => {
    const { repo } = fakeIdentityRepo()
    const verifier = new JwtVerifier({ issuer: 'imontour-local', audience: 'imontour-api', jwtSecret: SECRET })
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer('imontour-local')
      .setAudience('imontour-api')
      .setSubject('bob')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode(SECRET))
    const authenticate = createAuthenticator({ appEnv: 'local', identityRepo: repo, localVerifier: verifier })
    expect(await authenticate(fakeEvent({ headers: { authorization: `Bearer ${token}` } }))).toBe(
      'user-for-imontour-local|bob',
    )
    expect(await rejection(authenticate(fakeEvent({ headers: { authorization: 'Bearer not-a-jwt' } })))).toBeInstanceOf(
      UnauthorizedError,
    )
  })
})

describe('withAuth', () => {
  it('passes the userId to the route, and an unauthenticated request gets the JSON 401', async () => {
    const { repo } = fakeIdentityRepo()
    const authenticate = createAuthenticator({ appEnv: 'prod', identityRepo: repo })
    const handler = defineRoutes({
      'GET /v1/me': withAuth(authenticate, async (_event, ctx) => json(200, { userId: ctx.userId })),
    })
    const ok = await handler(fakeEvent({ routeKey: 'GET /v1/me', claims: { iss: ISSUER, sub: 'abc' } }))
    expect(parseBody(ok)).toEqual({ userId: `user-for-${ISSUER}|abc` })

    const denied = await handler(fakeEvent({ routeKey: 'GET /v1/me', requestId: 'r-401' }))
    expect(denied.statusCode).toBe(401)
    expect(parseBody(denied)).toEqual({ error: { code: 'unauthorized', message: 'Invalid or missing token' } })
    expect(denied.headers?.['x-request-id']).toBe('r-401')
  })
})

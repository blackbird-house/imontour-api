/**
 * /v1/me (UsersFunction) through the Lambda handler over in-memory use cases. Ported from the Phase 1 Hono/Postgres
 * route tests (docs/superpowers/plans/2026-12-11-serverless-phase1-removed-tests.md).
 */
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_BODY_BYTES } from '../../../../src/adapters/http/body.js'
import { ServiceUnavailableError } from '../../../../src/application/ports/IdentityVerifier.js'
import type { Identity } from '../../../../src/domain/users/User.js'
import { createMemoryHandlers, type TestResponse } from '../../../helpers/memoryHandlers.js'

type Json = Record<string, unknown>

let t = createMemoryHandlers()
beforeEach(() => {
  t = createMemoryHandlers()
})

const body = (res: TestResponse) => res.json<Json>()

function expectError(res: TestResponse, status: number, code: string): Json {
  expect(res.status).toBe(status)
  expect(res.header('content-type')).toBe('application/json')
  const b = body(res)
  expect(b.error).toMatchObject({ code })
  return b
}

describe('GET /v1/me', () => {
  it('provisions the user on the first authenticated request and returns the profile', async () => {
    const subject = randomUUID()
    const res = await t.call('/v1/me', { as: subject })
    expect(res.status).toBe(200)
    expect(res.header('content-type')).toBe('application/json')
    const me = body(res)
    expect(me).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      displayName: null,
      email: null,
      locale: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    })
    expect(me.id).not.toBe(subject)
    expect(t.users.size).toBe(1)
  })

  it('returns the same user on every request for the same identity', async () => {
    const subject = randomUUID()
    const first = body(await t.call('/v1/me', { as: subject }))
    const second = body(await t.call('/v1/me', { as: subject }))
    expect(second).toEqual(first)
    expect(t.users.size).toBe(1)
    expect(second.id).toBe(await t.userIdFor(subject))
  })

  it('copies a verified token email on provisioning, and ignores an unverified one', async () => {
    const verified = await t.call('/v1/me', {
      as: randomUUID(),
      claims: { email: 'ana@example.com', email_verified: 'true' },
    })
    expect(body(verified)).toMatchObject({ email: 'ana@example.com' })
    const unverified = await t.call('/v1/me', {
      as: randomUUID(),
      claims: { email: 'eve@example.com', email_verified: 'false' },
    })
    expect(body(unverified)).toMatchObject({ email: null })
  })

  it('gives different identities different users', async () => {
    const a = body(await t.call('/v1/me', { as: randomUUID() }))
    const b = body(await t.call('/v1/me', { as: randomUUID() }))
    expect(a.id).not.toBe(b.id)
  })

  it('creates one user for concurrent first requests', async () => {
    const subject = randomUUID()
    const responses = await Promise.all(Array.from({ length: 8 }, () => t.call('/v1/me', { as: subject })))
    expect(responses.map((r) => r.status)).toEqual(Array(8).fill(200))
    expect(new Set(responses.map((r) => body(r).id)).size).toBe(1)
    expect(t.users.size).toBe(1)
  })

  it('is 401 without authorizer claims, and creates nobody', async () => {
    expectError(await t.call('/v1/me'), 401, 'unauthorized')
    expectError(await t.call('/v1/me', { headers: { Authorization: 'Bearer nope' } }), 401, 'unauthorized')
    expect(t.users.size).toBe(0)
  })

  it('is 503, not 401, when the auth key service is down (local token check)', async () => {
    const down = createMemoryHandlers({
      verifier: {
        async verify() {
          throw new ServiceUnavailableError()
        },
      },
    })
    expectError(await down.call('/v1/me', { headers: { Authorization: 'Bearer x' } }), 503, 'service_unavailable')
  })

  it('scopes trips to the internal user: the same identity sees its trips, another does not', async () => {
    const subject = randomUUID()
    const trip = body(await t.call('/v1/trips', { method: 'POST', as: subject, json: { name: 'mine' } }))
    expect((await t.call(`/v1/trips/${trip.id as string}`, { as: subject })).status).toBe(200)
    expect((await t.call(`/v1/trips/${trip.id as string}`, { as: randomUUID() })).status).toBe(404)
    // The trip is stored under the internal id, not the provider subject.
    const userId = await t.userIdFor(subject)
    expect(userId).not.toBe(subject)
    expect(t.trips.trips.has(`${userId}/${trip.id as string}`)).toBe(true)
  })
})

describe('PATCH /v1/me', () => {
  it('updates displayName and locale', async () => {
    const subject = randomUUID()
    const res = await t.call('/v1/me', { method: 'PATCH', as: subject, json: { displayName: 'Ana', locale: 'pt-BR' } })
    expect(res.status).toBe(200)
    expect(body(res)).toMatchObject({ displayName: 'Ana', locale: 'pt-BR' })
    expect(body(await t.call('/v1/me', { as: subject }))).toMatchObject({ displayName: 'Ana', locale: 'pt-BR' })
  })

  it('changes only the fields sent, and null clears', async () => {
    const subject = randomUUID()
    await t.call('/v1/me', { method: 'PATCH', as: subject, json: { displayName: 'Ana', locale: 'en' } })
    const only = await t.call('/v1/me', { method: 'PATCH', as: subject, json: { locale: 'fr' } })
    expect(body(only)).toMatchObject({ displayName: 'Ana', locale: 'fr' })
    const cleared = await t.call('/v1/me', { method: 'PATCH', as: subject, json: { displayName: null } })
    expect(body(cleared)).toMatchObject({ displayName: null, locale: 'fr' })
  })

  it('strips unknown fields: id and email cannot be changed', async () => {
    const subject = randomUUID()
    const before = body(await t.call('/v1/me', { as: subject }))
    const res = await t.call('/v1/me', {
      method: 'PATCH',
      as: subject,
      json: { displayName: 'Ana', id: randomUUID(), email: 'evil@example.com' },
    })
    expect(body(res)).toMatchObject({ id: before.id, email: null, displayName: 'Ana' })
  })

  it.each([
    ['an empty object', {}],
    ['only unknown fields', { nope: 1 }],
    ['a non-string displayName', { displayName: 5 }],
    ['an over-long displayName', { displayName: 'x'.repeat(101) }],
    ['a NUL in displayName', { displayName: 'a\u0000b' }],
    ['a malformed locale', { locale: 'not a locale' }],
    ['an over-long locale', { locale: `en-${'x'.repeat(40)}` }],
  ])('rejects %s with 422', async (_label, json) => {
    expectError(await t.call('/v1/me', { method: 'PATCH', as: randomUUID(), json }), 422, 'unprocessable')
  })

  it('accepts a 100 character displayName and an underscore locale', async () => {
    const res = await t.call('/v1/me', {
      method: 'PATCH',
      as: randomUUID(),
      json: { displayName: 'x'.repeat(100), locale: 'en_GB' },
    })
    expect(res.status).toBe(200)
  })

  it('is 400 for malformed JSON, 415 for another content type, 413 above 1 MB, 401 without a token', async () => {
    const as = randomUUID()
    const send = (contentType: string, text: string) =>
      t.call('/v1/me', { method: 'PATCH', as, headers: { 'Content-Type': contentType }, body: text })
    expectError(await send('application/json', '{'), 400, 'bad_request')
    expectError(await send('text/plain', '{}'), 415, 'unsupported_media_type')
    expectError(
      await send('application/json', JSON.stringify({ displayName: 'x'.repeat(MAX_BODY_BYTES) })),
      413,
      'payload_too_large',
    )
    expectError(await t.call('/v1/me', { method: 'PATCH', json: { displayName: 'x' } }), 401, 'unauthorized')
  })
})

describe('DELETE /v1/me', () => {
  /** A handler set whose account deletion records the provider cleanup and Apple revokes. */
  function recording(options: { failCleanup?: boolean; failRevoke?: boolean } = {}) {
    const deleted: Identity[] = []
    const revoked: string[] = []
    const h = createMemoryHandlers({
      identityAdmin: {
        async deleteIdentity(identity) {
          if (options.failCleanup) throw new Error('provider down')
          deleted.push(identity)
        },
      },
      appleRevoker: {
        async revoke(code) {
          if (options.failRevoke) throw new Error('apple down')
          revoked.push(code)
        },
      },
    })
    return { h, deleted, revoked }
  }

  it('hard-deletes the user and their trips, leaves other users alone, and cleans up at the provider', async () => {
    const { h, deleted } = recording()
    const subject = randomUUID()
    const bystander = randomUUID()
    await h.call('/v1/trips', { method: 'POST', as: subject, json: { name: 'doomed' } })
    const kept = body(await h.call('/v1/trips', { method: 'POST', as: bystander, json: { name: 'kept' } }))
    const userId = await h.userIdFor(subject)

    const res = await h.call('/v1/me', { method: 'DELETE', as: subject })
    expect(res.status).toBe(204)
    expect(res.body).toBeUndefined()

    expect(h.users.has(userId)).toBe(false)
    expect([...h.trips.trips.keys()].some((k) => k.startsWith(`${userId}/`))).toBe(false)
    expect(deleted).toEqual([{ issuer: 'test', subject }])
    expect((await h.call(`/v1/trips/${kept.id as string}`, { as: bystander })).status).toBe(200)
  })

  it('still answers 204 when the provider cleanup fails, and logs it', async () => {
    const { h } = recording({ failCleanup: true })
    const subject = randomUUID()
    await h.call('/v1/me', { as: subject })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await h.call('/v1/me', { method: 'DELETE', as: subject })).status).toBe(204)
      expect(spy).toHaveBeenCalledWith('identity provider cleanup failed', 'test', expect.any(Error))
    } finally {
      spy.mockRestore()
    }
    expect(h.users.size).toBe(0)
  })

  it('revokes the Apple grant when the app sends an authorization code, and ignores it otherwise', async () => {
    const { h, revoked } = recording()
    const withCode = randomUUID()
    await h.call('/v1/me', { as: withCode })
    const res = await h.call('/v1/me', {
      method: 'DELETE',
      as: withCode,
      headers: { 'X-Apple-Authorization-Code': ' code-123 ' },
    })
    expect(res.status).toBe(204)
    expect(revoked).toEqual(['code-123'])

    const without = randomUUID()
    await h.call('/v1/me', { as: without })
    expect((await h.call('/v1/me', { method: 'DELETE', as: without })).status).toBe(204)
    expect(revoked).toEqual(['code-123'])
  })

  it('reads the Apple code header case-insensitively and rejects one over 2048 characters with 400', async () => {
    const { h, revoked } = recording()
    expect(
      (await h.call('/v1/me', { method: 'DELETE', as: 'a', headers: { 'x-apple-authorization-code': 'c1' } })).status,
    ).toBe(204)
    expect(revoked).toEqual(['c1'])
    const long = await h.call('/v1/me', {
      method: 'DELETE',
      as: 'b',
      headers: { 'X-Apple-Authorization-Code': 'x'.repeat(2049) },
    })
    const b = expectError(long, 400, 'bad_request')
    expect((b.error as Json).message).toMatch(/^X-Apple-Authorization-Code: /)
  })

  it('still answers 204 when the Apple revoke fails, and logs it', async () => {
    const { h } = recording({ failRevoke: true })
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await h.call('/v1/me', {
        method: 'DELETE',
        as: randomUUID(),
        headers: { 'X-Apple-Authorization-Code': 'c' },
      })
      expect(res.status).toBe(204)
      expect(spy).toHaveBeenCalledWith('apple token revoke failed', expect.any(Error))
    } finally {
      spy.mockRestore()
    }
  })

  it('does not apply the body limit to DELETE', async () => {
    const res = await t.call('/v1/me', {
      method: 'DELETE',
      as: randomUUID(),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ x: 'x'.repeat(MAX_BODY_BYTES) }),
    })
    expect(res.status).toBe(204)
  })

  it('is 401 without a token', async () => {
    expectError(await t.call('/v1/me', { method: 'DELETE' }), 401, 'unauthorized')
  })

  it('is idempotent: repeating the delete with a still-valid token is 204 again and leaves no account behind', async () => {
    const subject = randomUUID()
    await t.call('/v1/me', { as: subject })
    expect((await t.call('/v1/me', { method: 'DELETE', as: subject })).status).toBe(204)
    const again = await t.call('/v1/me', { method: 'DELETE', as: subject })
    expect(again.status).toBe(204)
    expect(again.body).toBeUndefined()
    // The repeated call signs in again (a fresh account) and deletes that too.
    expect(t.users.size).toBe(0)
  })

  it('a still-valid token after deletion starts a fresh, empty account', async () => {
    const subject = randomUUID()
    const old = body(await t.call('/v1/me', { as: subject }))
    await t.call('/v1/me', { method: 'DELETE', as: subject })
    const fresh = body(await t.call('/v1/me', { as: subject }))
    expect(fresh.id).not.toBe(old.id)
  })
})

describe('unexpected failures', () => {
  it('returns a JSON 500 without leaking details when the user lookup fails', async () => {
    t.identityRepo.resolveUserId = () => Promise.reject(new Error('db exploded'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const b = expectError(await t.call('/v1/me', { as: randomUUID() }), 500, 'internal')
      expect(JSON.stringify(b)).not.toContain('exploded')
    } finally {
      spy.mockRestore()
    }
  })
})

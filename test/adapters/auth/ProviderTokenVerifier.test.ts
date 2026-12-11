import { SignJWT, generateKeyPair, type CryptoKey } from 'jose'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  ProviderKeysUnavailable,
  ProviderTokenRejected,
  ProviderTokenVerifier,
  parseUsername,
  usernameFor,
} from '../../../src/adapters/auth/ProviderTokenVerifier.js'

const APPLE_ISS = 'https://appleid.apple.com'
const APPLE_AUD = 'com.example.imontour'
const GOOGLE_AUD = '123-abc.apps.googleusercontent.com'

let privateKey: CryptoKey
let publicKey: CryptoKey

beforeAll(async () => {
  ;({ privateKey, publicKey } = await generateKeyPair('RS256'))
})

type Claims = Record<string, unknown> & { iss?: string; aud?: string; sub?: string; iat?: number; exp?: number }

function sign(claims: Claims, alg = 'RS256', key: CryptoKey | Uint8Array = privateKey): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const { iss, aud, sub, iat, exp, ...rest } = claims
  return new SignJWT(rest)
    .setProtectedHeader({ alg })
    .setIssuer(iss ?? APPLE_ISS)
    .setAudience(aud ?? APPLE_AUD)
    .setSubject(sub ?? '001234.abc')
    .setIssuedAt(iat ?? now)
    .setExpirationTime(exp ?? now + 600)
    .sign(key)
}

function verifier(overrides: Partial<ConstructorParameters<typeof ProviderTokenVerifier>[0]> = {}) {
  return new ProviderTokenVerifier({
    appleAudiences: [APPLE_AUD],
    googleAudiences: [GOOGLE_AUD],
    keys: { apple: async () => publicKey, google: async () => publicKey },
    ...overrides,
  })
}

describe('ProviderTokenVerifier', () => {
  it('accepts a valid Apple token and reads email_verified "true"', async () => {
    const token = await sign({ email: 'a@privaterelay.appleid.com', email_verified: 'true' })
    await expect(verifier().verify('apple', token)).resolves.toEqual({
      provider: 'apple',
      subject: '001234.abc',
      email: 'a@privaterelay.appleid.com',
      emailVerified: true,
    })
  })

  it.each(['accounts.google.com', 'https://accounts.google.com'])('accepts Google issuer %s', async (iss) => {
    const token = await sign({ iss, aud: GOOGLE_AUD, sub: '1099', email: 'g@gmail.com', email_verified: true })
    const id = await verifier().verify('google', token)
    expect(id).toEqual({ provider: 'google', subject: '1099', email: 'g@gmail.com', emailVerified: true })
  })

  it('returns an unverified email with emailVerified false', async () => {
    const token = await sign({ iss: 'accounts.google.com', aud: GOOGLE_AUD, email: 'g@x.test', email_verified: false })
    const id = await verifier().verify('google', token)
    expect(id.emailVerified).toBe(false)
    expect(id.email).toBe('g@x.test')
  })

  describe('rejects', () => {
    const now = Math.floor(Date.now() / 1000)
    const cases: Array<[string, () => Promise<string>, ('apple' | 'google')?, Parameters<typeof verifier>[0]?]> = [
      ['a wrong issuer', () => sign({ iss: 'https://evil.test' })],
      ['an audience not in the list', () => sign({ aud: 'com.other.app' })],
      ['any token when the audience list is empty', () => sign({}), 'apple', { appleAudiences: [] }],
      ['an expired token', () => sign({ iat: now - 120, exp: now - 61 })],
      ['a token issued more than 10 minutes (plus tolerance) ago', () => sign({ iat: now - 12 * 60, exp: now + 600 })],
      ['an HS256 token', () => sign({}, 'HS256', new TextEncoder().encode('a-secret-that-is-long-enough-123'))],
      ['an Apple token checked as Google', () => sign({}), 'google'],
      ['an empty string', async () => ''],
      ['a non-JWT', async () => 'not.a.jwt'],
      ['a subject longer than 255 characters', () => sign({ sub: 'x'.repeat(256) })],
    ]
    it.each(cases)('%s', async (_name, make, provider = 'apple', config) => {
      await expect(verifier(config).verify(provider, await make())).rejects.toBeInstanceOf(ProviderTokenRejected)
    })
  })

  it('reports ProviderKeysUnavailable when the key set cannot be fetched', async () => {
    const v = verifier({
      keys: {
        apple: async () => {
          throw new TypeError('fetch failed')
        },
      },
    })
    await expect(v.verify('apple', await sign({}))).rejects.toBeInstanceOf(ProviderKeysUnavailable)
  })
})

describe('usernames', () => {
  it('builds provider_subject', () => {
    expect(usernameFor('apple', 'x')).toBe('apple_x')
  })

  it('parses a provider username', () => {
    expect(parseUsername('google_123')).toEqual({ provider: 'google', subject: '123' })
    expect(parseUsername('apple_001234.abc_def')).toEqual({ provider: 'apple', subject: '001234.abc_def' })
  })

  it.each(['facebook_1', 'apple_', 'a@b.c', ''])('rejects %j', (name) => {
    expect(parseUsername(name)).toBeNull()
  })
})

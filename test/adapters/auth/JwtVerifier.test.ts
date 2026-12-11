import { SignJWT } from 'jose'
import { describe, expect, it } from 'vitest'
import { JwtVerifier } from '../../../src/adapters/auth/JwtVerifier.js'

const issuer = 'https://issuer.test'
const audience = 'client-id'
const jwtSecret = 'a-local-test-secret-that-is-long-enough'
const sub = '00000000-0000-4000-8000-000000000001'

function token(claims: Record<string, unknown>): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(sub)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(jwtSecret))
}

describe('JwtVerifier email claim', () => {
  const verifier = new JwtVerifier({ issuer, audience, jwtSecret })

  it('keeps the email when email_verified is true', async () => {
    const identity = await verifier.verify(await token({ email: 'a@example.com', email_verified: true }))
    expect(identity).toEqual({ issuer, subject: sub, email: 'a@example.com' })
  })

  it("keeps the email when email_verified is the string 'true' (Sign in with Apple)", async () => {
    const identity = await verifier.verify(await token({ email: 'a@example.com', email_verified: 'true' }))
    expect(identity.email).toBe('a@example.com')
  })

  it('drops an unverified email', async () => {
    const identity = await verifier.verify(await token({ email: 'a@example.com', email_verified: false }))
    expect(identity).toEqual({ issuer, subject: sub })
  })

  it('drops an email without email_verified', async () => {
    const identity = await verifier.verify(await token({ email: 'a@example.com' }))
    expect(identity.email).toBeUndefined()
  })
})

describe('JwtVerifier audience', () => {
  const verifier = new JwtVerifier({ issuer, audience, jwtSecret })
  const key = new TextEncoder().encode(jwtSecret)

  /** A token with exactly these claims besides sub, iss, iat and exp (no aud unless given). */
  function bare(claims: Record<string, unknown>): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(sub)
      .setIssuer(issuer)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key)
  }

  it('accepts an ID token whose aud is the client id, also inside a list', async () => {
    expect(await verifier.verify(await token({}))).toEqual({ issuer, subject: sub })
    expect(await verifier.verify(await bare({ aud: ['other', audience] }))).toEqual({ issuer, subject: sub })
  })

  it('accepts a Cognito access token: no aud, client_id is the client id', async () => {
    const access = await bare({ client_id: audience, token_use: 'access', scope: 'aws.cognito.signin.user.admin' })
    expect(await verifier.verify(access)).toEqual({ issuer, subject: sub })
  })

  it('rejects an access token for another client', async () => {
    await expect(verifier.verify(await bare({ client_id: 'other-client', token_use: 'access' }))).rejects.toThrow(
      'Invalid or missing token',
    )
  })

  it('rejects a token with neither aud nor client_id', async () => {
    await expect(verifier.verify(await bare({}))).rejects.toThrow('Invalid or missing token')
  })

  it('checks aud, not client_id, when the token has an aud', async () => {
    await expect(verifier.verify(await bare({ aud: 'other', client_id: audience }))).rejects.toThrow(
      'Invalid or missing token',
    )
  })
})

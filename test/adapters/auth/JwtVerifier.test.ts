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

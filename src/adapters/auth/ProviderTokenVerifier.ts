/**
 * Verifies Sign in with Apple and Google ID tokens that the iOS app got from the native sign-in sheets.
 * Used by the Cognito custom-auth triggers (src/handlers/authTriggers.ts); see
 * docs/superpowers/specs/2026-12-11-native-social-sign-in-design.md.
 */

import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'
import { isKeyFetchFailure } from './JwtVerifier.js'

export type Provider = 'apple' | 'google'

export type ProviderIdentity = { provider: Provider; subject: string; email?: string; emailVerified: boolean }

export type ProviderTokenConfig = {
  appleAudiences: string[]
  googleAudiences: string[]
  /** Milliseconds since the epoch; for tests. Defaults to Date.now. */
  now?: () => number
  /** Key resolvers; for tests. Default to the providers' remote key sets. */
  keys?: Partial<Record<Provider, JWTVerifyGetKey>>
}

/** The token is not a valid ID token for this app and provider. */
export class ProviderTokenRejected extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = 'ProviderTokenRejected'
  }
}

/** The provider's public keys could not be fetched; the token was not judged. */
export class ProviderKeysUnavailable extends Error {
  constructor() {
    super('provider keys unavailable')
    this.name = 'ProviderKeysUnavailable'
  }
}

const PROVIDERS: Record<Provider, { jwksUrl: string; issuers: string[] }> = {
  apple: { jwksUrl: 'https://appleid.apple.com/auth/keys', issuers: ['https://appleid.apple.com'] },
  google: {
    jwksUrl: 'https://www.googleapis.com/oauth2/v3/certs',
    issuers: ['https://accounts.google.com', 'accounts.google.com'],
  },
}

const MAX_SUBJECT_LENGTH = 255
const MAX_EMAIL_LENGTH = 320

export function usernameFor(provider: Provider, subject: string): string {
  return `${provider}_${subject}`
}

export function parseUsername(username: string): { provider: Provider; subject: string } | null {
  const sep = username.indexOf('_')
  if (sep < 0) return null
  const provider = username.slice(0, sep)
  const subject = username.slice(sep + 1)
  if ((provider !== 'apple' && provider !== 'google') || subject === '') return null
  return { provider, subject }
}

export class ProviderTokenVerifier {
  private readonly keys: Record<Provider, JWTVerifyGetKey>

  constructor(private readonly config: ProviderTokenConfig) {
    this.keys = {
      apple: config.keys?.apple ?? createRemoteJWKSet(new URL(PROVIDERS.apple.jwksUrl)),
      google: config.keys?.google ?? createRemoteJWKSet(new URL(PROVIDERS.google.jwksUrl)),
    }
  }

  async verify(provider: Provider, token: string): Promise<ProviderIdentity> {
    const audiences = provider === 'apple' ? this.config.appleAudiences : this.config.googleAudiences
    if (audiences.length === 0) throw new ProviderTokenRejected(`no ${provider} audience configured`)
    if (token === '') throw new ProviderTokenRejected('empty token')

    const getKey = this.keys[provider]
    let payload
    try {
      ;({ payload } = await jwtVerify(token, getKey, {
        issuer: PROVIDERS[provider].issuers,
        audience: audiences,
        algorithms: ['RS256'],
        clockTolerance: 60,
        maxTokenAge: '10m',
        requiredClaims: ['exp', 'iat', 'sub'],
        currentDate: this.config.now ? new Date(this.config.now()) : undefined,
      }))
    } catch (err) {
      if (isKeyFetchFailure(err)) throw new ProviderKeysUnavailable()
      throw new ProviderTokenRejected((err as Error).message)
    }

    const { sub, email, email_verified: verified } = payload
    if (typeof sub !== 'string' || sub === '' || sub.length > MAX_SUBJECT_LENGTH) {
      throw new ProviderTokenRejected('bad subject')
    }
    const identity: ProviderIdentity = {
      provider,
      subject: sub,
      emailVerified: verified === true || verified === 'true',
    }
    if (typeof email === 'string' && email !== '' && email.length <= MAX_EMAIL_LENGTH) identity.email = email
    return identity
  }
}

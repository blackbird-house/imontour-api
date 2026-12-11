/**
 * JWT verifier adapter: Cognito tokens (JWKS) in deployed environments, HS256 tokens (`npm run token`) locally.
 */

import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose'
import type { Identity } from '../../domain/users/User.js'
import {
  ServiceUnavailableError,
  UnauthorizedError,
  type IdentityVerifier,
} from '../../application/ports/IdentityVerifier.js'

export type JwtConfig = {
  issuer: string
  audience: string
  jwksUrl?: string
  jwtSecret?: string
}

const ASYMMETRIC_ALGS = ['ES256', 'RS256', 'EdDSA']
const MAX_SUBJECT_LENGTH = 255
const MAX_EMAIL_LENGTH = 320

/** True when a JWKS key lookup failed for a reason other than a bad token (network, timeout, invalid key set). */
export function isKeyFetchFailure(err: unknown): boolean {
  if (!(err instanceof errors.JOSEError)) return true
  return err instanceof errors.JWKSTimeout || err instanceof errors.JWKSInvalid || err.code === errors.JOSEError.code
}

function guardKeyFetch(getKey: JWTVerifyGetKey): JWTVerifyGetKey {
  return async (header, token) => {
    try {
      return await getKey(header, token)
    } catch (err) {
      throw isKeyFetchFailure(err) ? new ServiceUnavailableError() : err
    }
  }
}

export class JwtVerifier implements IdentityVerifier {
  private readonly secretKey?: Uint8Array
  private readonly resolveKey?: JWTVerifyGetKey
  private readonly algorithms: string[]

  constructor(private readonly config: JwtConfig) {
    if (config.jwtSecret) {
      this.secretKey = new TextEncoder().encode(config.jwtSecret)
      this.algorithms = ['HS256']
    } else if (config.jwksUrl) {
      this.resolveKey = guardKeyFetch(createRemoteJWKSet(new URL(config.jwksUrl)))
      this.algorithms = ASYMMETRIC_ALGS
    } else {
      throw new Error('JwtVerifier: provide jwksUrl or jwtSecret')
    }
  }

  async verify(token: string): Promise<Identity> {
    let payload: JWTPayload
    try {
      const opts = {
        issuer: this.config.issuer,
        audience: this.config.audience,
        clockTolerance: 60,
        requiredClaims: ['exp', 'sub'],
        algorithms: this.algorithms,
      }
      const result = this.secretKey
        ? await jwtVerify(token, this.secretKey, opts)
        : await jwtVerify(token, this.resolveKey as JWTVerifyGetKey, opts)
      payload = result.payload
    } catch (err) {
      if (err instanceof ServiceUnavailableError) throw err
      throw new UnauthorizedError()
    }

    const { sub, iss, email, email_verified: emailVerified } = payload
    if (typeof iss !== 'string' || typeof sub !== 'string' || sub === '' || sub.length > MAX_SUBJECT_LENGTH) {
      throw new UnauthorizedError()
    }

    const identity: Identity = { issuer: iss, subject: sub }
    // Only a verified email is kept: an unverified one could name someone else's address (the admin
    // export finds users by email). Sign in with Apple sends email_verified as the string "true".
    const verified = emailVerified === true || emailVerified === 'true'
    if (verified && typeof email === 'string' && email !== '' && email.length <= MAX_EMAIL_LENGTH) {
      identity.email = email
    }
    return identity
  }
}

/**
 * Authentication for Lambda handlers behind API Gateway.
 *
 * Deployed (dev, staging, prod): API Gateway's JWT authorizer has already verified the token, so this only reads
 * `requestContext.authorizer.jwt.claims` (`iss`, `sub`) and resolves our userId through the IdentityRepository port,
 * the way the Hono bearer middleware does today. An event without claims is 401: never verify a bearer here.
 *
 * Local only (`APP_ENV=local`): `sam local` does not run JWT authorizers, so the bearer token is verified with the
 * given verifier (JwtVerifier with AUTH_JWT_SECRET, tokens from `npm run token`). Other environments drop the
 * verifier when the authenticator is built, so that path cannot be taken there.
 */

import type { IdentityVerifier } from '../../application/ports/IdentityVerifier.js'
import { UnauthorizedError } from '../../application/ports/IdentityVerifier.js'
import type { IdentityRepository } from '../../application/users/IdentityRepository.js'
import type { Identity } from '../../domain/users/User.js'
import type { AppEnv } from '../../env.js'
import { header, jwtClaims, type HttpEvent, type JwtClaims } from './event.js'
import type { Route, RouteContext } from './handler.js'
import type { HttpResponse } from './response.js'

// Same limits JwtVerifier applies to a verified token.
const MAX_SUBJECT_LENGTH = 255
const MAX_EMAIL_LENGTH = 320

/** Resolves the caller's userId, or throws UnauthorizedError. */
export type Authenticator = (event: HttpEvent) => Promise<string>

export type AuthenticatorOptions = {
  appEnv: AppEnv
  identityRepo: IdentityRepository
  /** Used only when `appEnv` is `local` and the event carries no authorizer claims. Ignored elsewhere. */
  localVerifier?: IdentityVerifier
}

/** The identity in the authorizer's claims, with the email kept only when verified (as JwtVerifier does). */
export function identityFromClaims(claims: Record<string, unknown>): Identity {
  const { iss, sub, email, email_verified: emailVerified } = claims
  if (typeof iss !== 'string' || iss === '' || typeof sub !== 'string' || sub === '') throw new UnauthorizedError()
  if (sub.length > MAX_SUBJECT_LENGTH) throw new UnauthorizedError()

  const identity: Identity = { issuer: iss, subject: sub }
  const verified = emailVerified === true || emailVerified === 'true'
  if (verified && typeof email === 'string' && email !== '' && email.length <= MAX_EMAIL_LENGTH) {
    identity.email = email
  }
  return identity
}

function bearerToken(event: HttpEvent): string {
  const parts = (header(event, 'authorization') ?? '').trim().split(/\s+/)
  if (parts.length !== 2 || parts[0]!.toLowerCase() !== 'bearer' || parts[1] === '') {
    throw new UnauthorizedError()
  }
  return parts[1]!
}

export function createAuthenticator(options: AuthenticatorOptions): Authenticator {
  const { identityRepo } = options
  const localVerifier = options.appEnv === 'local' ? options.localVerifier : undefined

  return async (event) => {
    const claims: JwtClaims | undefined = jwtClaims(event)
    let identity: Identity
    if (claims) {
      identity = identityFromClaims(claims)
    } else if (localVerifier) {
      identity = await localVerifier.verify(bearerToken(event))
    } else {
      throw new UnauthorizedError()
    }
    return identityRepo.resolveUserId(identity)
  }
}

export type AuthedRouteContext = RouteContext & { userId: string }

/** Wraps a route so it runs only for an authenticated caller, with `ctx.userId` set. */
export function withAuth(
  authenticate: Authenticator,
  route: (event: HttpEvent, ctx: AuthedRouteContext) => Promise<HttpResponse>,
): Route {
  return async (event, ctx) => {
    const userId = await authenticate(event)
    return route(event, { ...ctx, userId })
  }
}

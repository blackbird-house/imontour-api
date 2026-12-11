/**
 * Bearer token middleware.
 * Verifies the JWT, resolves the userId, and stores it in Hono context.
 * Depends on ports — no concrete implementations imported here.
 */

import type { MiddlewareHandler } from 'hono'
import { UnauthorizedError } from '../../../application/ports/IdentityVerifier.js'
import type { IdentityVerifier } from '../../../application/ports/IdentityVerifier.js'
import type { IdentityRepository } from '../../../application/users/IdentityRepository.js'

export type AuthVariables = { userId: string }

export function bearerAuthMiddleware(
  verifier: IdentityVerifier,
  identityRepo: IdentityRepository,
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const parts = (c.req.header('Authorization') ?? '').trim().split(/\s+/)
    if (parts.length !== 2 || parts[0]!.toLowerCase() !== 'bearer' || parts[1] === '') {
      throw new UnauthorizedError()
    }
    const identity = await verifier.verify(parts[1]!)
    const userId = await identityRepo.resolveUserId(identity)
    c.set('userId', userId)
    await next()
  }
}

/**
 * Driven port: verifies a caller's token and returns the identity it proves.
 * Implemented by adapters/auth/JwtVerifier.
 */

import type { Identity } from '../../domain/users/User.js'

export interface IdentityVerifier {
  /** Rejects with UnauthorizedError for a bad token, ServiceUnavailableError when the keys cannot be fetched. */
  verify(token: string): Promise<Identity>
}

/** The caller is not authenticated: no token, or one that does not verify. */
export class UnauthorizedError extends Error {
  constructor() {
    super('Invalid or missing token')
    this.name = 'UnauthorizedError'
  }
}

/** The token could not be judged because the identity provider's keys are unavailable. */
export class ServiceUnavailableError extends Error {
  constructor() {
    super('Authentication service unavailable')
    this.name = 'ServiceUnavailableError'
  }
}

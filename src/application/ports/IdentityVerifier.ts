/**
 * Port: verifies a raw JWT and returns a verified identity.
 * Implementations live alongside this file (CognitoVerifier, etc.).
 */

import type { Identity } from '../../domain/users/User.js'

export interface IdentityVerifier {
  verify(token: string): Promise<Identity>
}

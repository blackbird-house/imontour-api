/** Driven port: maps a provider identity (issuer + subject) to our own userId, creating on first sight. */

import type { Identity } from '../../domain/users/User.js'

export interface IdentityRepository {
  /**
   * Returns the userId for this identity, creating a new user the first time.
   * Implementations must be safe against concurrent first-login races.
   */
  resolveUserId(identity: Identity): Promise<string>
}

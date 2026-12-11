/** Driven port: provider-side account cleanup when a user deletes their account. */

import type { Identity } from '../../domain/users/User.js'

export interface IdentityProviderAdmin {
  deleteIdentity(identity: Identity): Promise<void>
}

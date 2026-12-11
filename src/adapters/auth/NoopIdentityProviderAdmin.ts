/** IdentityProviderAdmin for runs without a user pool (local, tests): nothing to clean up. */

import type { IdentityProviderAdmin } from '../../application/ports/IdentityProviderAdmin.js'
import type { Identity } from '../../domain/users/User.js'

export class NoopIdentityProviderAdmin implements IdentityProviderAdmin {
  async deleteIdentity(_identity: Identity): Promise<void> {}
}

/** Port + noop adapter: provider-side account cleanup on user deletion. */

import type { Identity } from '../../domain/users/User.js'

export interface IdentityProviderAdmin {
  deleteIdentity(identity: Identity): Promise<void>
}

export class NoopIdentityProviderAdmin implements IdentityProviderAdmin {
  async deleteIdentity(_identity: Identity): Promise<void> {}
}

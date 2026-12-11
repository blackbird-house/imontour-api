import type { AppleTokenRevoker } from '../ports/AppleTokenRevoker.js'
import type { Clock } from '../ports/Clock.js'
import type { IdentityProviderAdmin } from '../ports/IdentityProviderAdmin.js'
import { DeleteAccount } from './DeleteAccount.js'
import { GetMe } from './GetMe.js'
import { UpdateMe } from './UpdateMe.js'
import type { UserRepository } from './UserRepository.js'

/** The user (account) use cases, as the HTTP adapters receive them. */
export type UserUseCases = {
  getMe: GetMe
  updateMe: UpdateMe
  deleteAccount: DeleteAccount
}

export function createUserUseCases(deps: {
  users: UserRepository
  identityAdmin: IdentityProviderAdmin
  appleRevoker: AppleTokenRevoker
  clock: Clock
}): UserUseCases {
  return {
    getMe: new GetMe(deps.users),
    updateMe: new UpdateMe(deps.users, deps.clock),
    deleteAccount: new DeleteAccount(deps.users, deps.identityAdmin, deps.appleRevoker),
  }
}

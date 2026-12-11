import type { AppleTokenRevoker } from '../ports/AppleTokenRevoker.js'
import type { IdentityProviderAdmin } from '../ports/IdentityProviderAdmin.js'
import type { UserRepository } from './UserRepository.js'

export type DeleteAccountInput = {
  userId: string
  /** The Sign in with Apple authorization code the app sent along, when the account signed in with Apple. */
  appleAuthorizationCode?: string
}

/**
 * Deletes the caller's account and all their data, then cleans up outside: each linked identity at the
 * identity provider (IdentityProviderAdmin), and the Sign in with Apple grant when the app sent a code
 * (AppleTokenRevoker). The outside cleanup is best effort: a failure is logged and the deletion still
 * succeeds. Idempotent: a user that is already gone is a success too.
 */
export class DeleteAccount {
  constructor(
    private readonly users: UserRepository,
    private readonly identityAdmin: IdentityProviderAdmin,
    private readonly appleRevoker: AppleTokenRevoker,
  ) {}

  async execute(input: DeleteAccountInput): Promise<void> {
    // The data first: a failure here fails the request, and the app retries.
    const identities = (await this.users.remove(input.userId)) ?? []

    await Promise.all(
      identities.map((identity) =>
        this.identityAdmin.deleteIdentity(identity).catch((err: unknown) => {
          console.error('identity provider cleanup failed', identity.issuer, err)
        }),
      ),
    )

    const appleCode = input.appleAuthorizationCode?.trim()
    if (appleCode) {
      await this.appleRevoker.revoke(appleCode).catch((err: unknown) => {
        console.error('apple token revoke failed', err)
      })
    }
  }
}

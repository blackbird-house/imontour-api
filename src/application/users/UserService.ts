/**
 * User use cases.
 * No HTTP, no AWS, no DynamoDB.
 */

import { NotFoundError } from '../../domain/shared/errors.js'
import type { Identity, UpdateUserInput, User } from '../../domain/users/User.js'
import type { UserRepository } from './UserRepository.js'

export type GetUserInput = { userId: string }
export type UpdateUserUseCaseInput = { userId: string; patch: UpdateUserInput }
export type DeleteAccountInput = {
  userId: string
  /** Called once per linked identity after the user is deleted, best-effort. */
  onIdentityDeleted: (identity: Identity) => Promise<void>
}

export class UserService {
  constructor(private readonly repo: UserRepository) {}

  async get(input: GetUserInput): Promise<User> {
    const user = await this.repo.get(input.userId)
    if (!user) throw new NotFoundError()
    return user
  }

  async update(input: UpdateUserUseCaseInput): Promise<User> {
    const user = await this.repo.update(input.userId, input.patch)
    if (!user) throw new NotFoundError()
    return user
  }

  async deleteAccount(input: DeleteAccountInput): Promise<void> {
    // Idempotent: a user that is already gone is still a success (204).
    const identities = (await this.repo.remove(input.userId)) ?? []
    // Provider cleanup is best-effort: a failure must not turn a successful deletion into an error.
    await Promise.all(
      identities.map((identity) =>
        input.onIdentityDeleted(identity).catch((err: unknown) => {
          console.error('identity provider cleanup failed', identity.issuer, err)
        }),
      ),
    )
  }
}

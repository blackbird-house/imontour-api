/** Driven port: persistence contract for users. */

import type { Identity, UpdateUserInput, User } from '../../domain/users/User.js'

export interface UserRepository {
  get(userId: string): Promise<User | null>
  /** Applies the patch and sets `updatedAt`. Null when the user does not exist. */
  update(userId: string, patch: UpdateUserInput, updatedAt: Date): Promise<User | null>
  /**
   * Hard-deletes the user and all their data (trips, devices, identities).
   * Returns the identities that were linked so the caller can clean up at the
   * identity provider, or null when the user does not exist.
   */
  remove(userId: string): Promise<Identity[] | null>
}

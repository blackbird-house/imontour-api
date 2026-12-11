import { NotFoundError } from '../../domain/shared/errors.js'
import type { User } from '../../domain/users/User.js'
import type { UserRepository } from './UserRepository.js'

export type GetMeInput = { userId: string }

/** The caller's own profile. Throws NotFoundError when the user does not exist. */
export class GetMe {
  constructor(private readonly users: UserRepository) {}

  async execute(input: GetMeInput): Promise<User> {
    const user = await this.users.get(input.userId)
    if (!user) throw new NotFoundError()
    return user
  }
}

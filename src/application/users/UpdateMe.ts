import { NotFoundError } from '../../domain/shared/errors.js'
import type { UpdateUserInput, User } from '../../domain/users/User.js'
import type { Clock } from '../ports/Clock.js'
import type { UserRepository } from './UserRepository.js'

export type UpdateMeInput = { userId: string; patch: UpdateUserInput }

/** Updates the caller's own profile, stamped with the clock time. Throws NotFoundError when the user does not exist. */
export class UpdateMe {
  constructor(
    private readonly users: UserRepository,
    private readonly clock: Clock,
  ) {}

  async execute(input: UpdateMeInput): Promise<User> {
    const user = await this.users.update(input.userId, input.patch, this.clock.now())
    if (!user) throw new NotFoundError()
    return user
  }
}

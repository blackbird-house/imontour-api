import { NotFoundError } from '../../domain/shared/errors.js'
import type { Clock } from '../ports/Clock.js'
import type { UserExport, UserExportReader } from './UserExportReader.js'

export type ExportUserDataInput = { email: string }

export type UserDataExport = { exportedAt: string; users: UserExport[] }

/**
 * Everything stored about the users with this email, for an operator answering an access request (GDPR).
 * Throws NotFoundError when no user has the email.
 */
export class ExportUserData {
  constructor(
    private readonly reader: UserExportReader,
    private readonly clock: Clock,
  ) {}

  async execute(input: ExportUserDataInput): Promise<UserDataExport> {
    const users = await this.reader.findByEmail(input.email)
    if (users.length === 0) throw new NotFoundError()
    return { exportedAt: this.clock.now().toISOString(), users }
  }
}

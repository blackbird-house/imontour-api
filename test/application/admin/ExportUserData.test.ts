import { describe, expect, it } from 'vitest'
import { ExportUserData } from '../../../src/application/admin/ExportUserData.js'
import type { UserExport, UserExportReader } from '../../../src/application/admin/UserExportReader.js'
import { NotFoundError } from '../../../src/domain/shared/errors.js'
import { FixedClock } from '../../helpers/fakePorts.js'

const found = { user: { id: 'u-1' }, identities: [], trips: [], devices: [] } as unknown as UserExport

describe('ExportUserData', () => {
  it('returns every user with the email, stamped with the clock time', async () => {
    const asked: string[] = []
    const reader: UserExportReader = {
      async findByEmail(email) {
        asked.push(email)
        return [found]
      },
    }
    const result = await new ExportUserData(reader, new FixedClock()).execute({ email: 'a@example.com' })
    expect(result).toEqual({ exportedAt: '2026-12-11T09:00:00.000Z', users: [found] })
    expect(asked).toEqual(['a@example.com'])
  })

  it('is NotFoundError when no user has the email', async () => {
    const reader: UserExportReader = { findByEmail: async () => [] }
    await expect(new ExportUserData(reader, new FixedClock()).execute({ email: 'x@example.com' })).rejects.toThrow(
      NotFoundError,
    )
  })
})

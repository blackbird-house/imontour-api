/** The user use cases over in-memory ports: no HTTP, no AWS. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UserRepository } from '../../../src/application/users/UserRepository.js'
import { createUserUseCases } from '../../../src/application/users/UserUseCases.js'
import { NotFoundError } from '../../../src/domain/shared/errors.js'
import type { Identity, User } from '../../../src/domain/users/User.js'
import { FixedClock } from '../../helpers/fakePorts.js'

const USER = 'user-1'
const APPLE: Identity = { issuer: 'https://cognito-idp.eu-north-1.amazonaws.com/pool', subject: 'apple-sub' }
const GOOGLE: Identity = { issuer: 'https://other.example', subject: 'google-sub' }

/** Users in a map; `remove` hands back the linked identities, like DynamoUserRepository. */
function memoryUsers(linked: Identity[] = [APPLE, GOOGLE]) {
  const users = new Map<string, User>()
  const events: string[] = []
  const repo: UserRepository = {
    async get(id) {
      return users.get(id) ?? null
    },
    async update(id, patch, updatedAt) {
      const u = users.get(id)
      if (!u) return null
      const next = { ...u, ...patch, updatedAt: updatedAt.toISOString() }
      users.set(id, next)
      return next
    },
    async remove(id) {
      events.push(`remove ${id}`)
      return users.delete(id) ? linked : null
    },
  }
  users.set(USER, {
    id: USER,
    displayName: null,
    email: 'a@example.com',
    locale: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  })
  return { repo, users, events }
}

function setup(options: { failIdentity?: boolean; failApple?: boolean } = {}) {
  const store = memoryUsers()
  const { events } = store
  const identityAdmin = {
    async deleteIdentity(identity: Identity) {
      events.push(`provider ${identity.subject}`)
      if (options.failIdentity) throw new Error('provider down')
    },
  }
  const appleRevoker = {
    async revoke(code: string) {
      events.push(`apple ${code}`)
      if (options.failApple) throw new Error('apple down')
    },
  }
  const clock = new FixedClock()
  const uc = createUserUseCases({ users: store.repo, identityAdmin, appleRevoker, clock })
  return { ...store, uc, clock }
}

let logged: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('GetMe and UpdateMe', () => {
  it('returns the profile, or NotFoundError', async () => {
    const { uc } = setup()
    expect(await uc.getMe.execute({ userId: USER })).toMatchObject({ id: USER })
    await expect(uc.getMe.execute({ userId: 'nobody' })).rejects.toThrow(NotFoundError)
  })

  it('updates the profile with the clock time, or NotFoundError', async () => {
    const { uc } = setup()
    expect(await uc.updateMe.execute({ userId: USER, patch: { displayName: 'Ada' } })).toMatchObject({
      displayName: 'Ada',
      updatedAt: '2026-12-11T09:00:00.000Z',
    })
    await expect(uc.updateMe.execute({ userId: 'nobody', patch: {} })).rejects.toThrow(NotFoundError)
  })
})

describe('DeleteAccount', () => {
  it('deletes the data first, then every linked identity at the provider, then revokes the Apple grant', async () => {
    const { uc, users, events } = setup()
    await uc.deleteAccount.execute({ userId: USER, appleAuthorizationCode: ' the-code ' })
    expect(users.has(USER)).toBe(false)
    expect(events).toEqual([`remove ${USER}`, 'provider apple-sub', 'provider google-sub', 'apple the-code'])
  })

  it('does not call Apple without a code (absent or blank)', async () => {
    for (const appleAuthorizationCode of [undefined, '   ']) {
      const { uc, events } = setup()
      await uc.deleteAccount.execute({ userId: USER, appleAuthorizationCode })
      expect(events.some((e) => e.startsWith('apple'))).toBe(false)
    }
  })

  it('still succeeds when the provider cleanup and the Apple revoke fail, and logs both', async () => {
    const { uc, users } = setup({ failIdentity: true, failApple: true })
    await expect(uc.deleteAccount.execute({ userId: USER, appleAuthorizationCode: 'c' })).resolves.toBeUndefined()
    expect(users.has(USER)).toBe(false)
    expect(logged).toHaveBeenCalledWith('identity provider cleanup failed', APPLE.issuer, expect.any(Error))
    expect(logged).toHaveBeenCalledWith('identity provider cleanup failed', GOOGLE.issuer, expect.any(Error))
    expect(logged).toHaveBeenCalledWith('apple token revoke failed', expect.any(Error))
  })

  it('is a success for a user that is already gone (no provider cleanup, Apple still revoked)', async () => {
    const { uc, events } = setup()
    await uc.deleteAccount.execute({ userId: USER })
    events.length = 0
    await uc.deleteAccount.execute({ userId: USER, appleAuthorizationCode: 'c' })
    expect(events).toEqual([`remove ${USER}`, 'apple c'])
  })

  it('fails, and cleans up nothing outside, when deleting the data fails', async () => {
    const { uc, repo, events } = setup()
    repo.remove = async () => {
      throw new Error('throttled')
    }
    await expect(uc.deleteAccount.execute({ userId: USER, appleAuthorizationCode: 'c' })).rejects.toThrow('throttled')
    expect(events).toEqual([])
  })
})

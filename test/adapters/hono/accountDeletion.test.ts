/**
 * DELETE /v1/me through the real route, wired the way the users function wires it: with a user pool id the
 * Cognito user is deleted too (native-social-sign-in/7).
 */
import {
  AdminDeleteUserCommand,
  ListUsersCommand,
  type CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createIdentityProviderAdmin } from '../../../src/adapters/auth/CognitoIdentityProviderAdmin.js'
import { createMemoryApp } from '../../helpers/memoryApp.js'

const POOL = 'eu-north-1_AbC123'
const ISSUER = `https://cognito-idp.eu-north-1.amazonaws.com/${POOL}`

/** A Cognito client that records commands; `fail` makes every call reject. */
function fakeCognito(options: { fail?: boolean } = {}) {
  const sent: Array<{ name: string; input: unknown }> = []
  const client = {
    send: async (command: { constructor: { name: string }; input: unknown }) => {
      sent.push({ name: command.constructor.name, input: command.input })
      if (options.fail) throw new Error('cognito is down')
      if (command instanceof ListUsersCommand) return { Users: [{ Username: 'apple_001234.abc' }] }
      if (command instanceof AdminDeleteUserCommand) return {}
      return {}
    },
  } as unknown as CognitoIdentityProviderClient
  return { client, sent }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('DELETE /v1/me with Cognito wired in', () => {
  it('deletes the account and the Cognito user it signed in with', async () => {
    const cognito = fakeCognito()
    const { request } = createMemoryApp({
      issuer: ISSUER,
      identityAdmin: createIdentityProviderAdmin(POOL, cognito.client),
    })
    expect((await request('/v1/me', { as: 'abc' })).status).toBe(200)

    const res = await request('/v1/me', { as: 'abc', method: 'DELETE' })

    expect(res.status).toBe(204)
    expect(cognito.sent).toEqual([
      { name: 'ListUsersCommand', input: { UserPoolId: POOL, Filter: 'sub = "abc"', Limit: 1 } },
      { name: 'AdminDeleteUserCommand', input: { UserPoolId: POOL, Username: 'apple_001234.abc' } },
    ])
  })

  it('still answers 204 when Cognito fails, and logs it', async () => {
    const cognito = fakeCognito({ fail: true })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { request } = createMemoryApp({
      issuer: ISSUER,
      identityAdmin: createIdentityProviderAdmin(POOL, cognito.client),
    })
    await request('/v1/me', { as: 'abc' })

    const res = await request('/v1/me', { as: 'abc', method: 'DELETE' })

    expect(res.status).toBe(204)
    expect(cognito.sent.map((c) => c.name)).toEqual(['ListUsersCommand'])
    expect(logged).toHaveBeenCalledWith('identity provider cleanup failed', ISSUER, expect.any(Error))
  })

  it('touches no Cognito user for an identity from another issuer', async () => {
    const cognito = fakeCognito()
    const { request } = createMemoryApp({
      issuer: 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_Other',
      identityAdmin: createIdentityProviderAdmin(POOL, cognito.client),
    })
    await request('/v1/me', { as: 'abc' })

    expect((await request('/v1/me', { as: 'abc', method: 'DELETE' })).status).toBe(204)
    expect(cognito.sent).toEqual([])
  })
})

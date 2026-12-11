import {
  AdminDeleteUserCommand,
  ListUsersCommand,
  UserNotFoundException,
  type CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider'
import { describe, expect, it } from 'vitest'
import {
  CognitoIdentityProviderAdmin,
  createIdentityProviderAdmin,
} from '../../../src/adapters/auth/CognitoIdentityProviderAdmin.js'
import { NoopIdentityProviderAdmin } from '../../../src/adapters/auth/NoopIdentityProviderAdmin.js'

const POOL = 'eu-north-1_AbC123'
const ISSUER = `https://cognito-idp.eu-north-1.amazonaws.com/${POOL}`

/** Records the commands sent; answers ListUsers with `users` and AdminDeleteUser with `deleteError` if set. */
function fakeClient(users: Array<{ Username: string }>, deleteError?: Error) {
  const sent: Array<{ name: string; input: unknown }> = []
  const client = {
    send: async (command: { constructor: { name: string }; input: unknown }) => {
      sent.push({ name: command.constructor.name, input: command.input })
      if (command instanceof ListUsersCommand) return { Users: users }
      if (command instanceof AdminDeleteUserCommand && deleteError) throw deleteError
      return {}
    },
  } as unknown as CognitoIdentityProviderClient
  return { client, sent }
}

describe('CognitoIdentityProviderAdmin', () => {
  it('finds the user by sub and deletes it', async () => {
    const { client, sent } = fakeClient([{ Username: 'apple_001234.abc' }])
    await new CognitoIdentityProviderAdmin({ userPoolId: POOL }, client).deleteIdentity({
      issuer: ISSUER,
      subject: 'abc',
    })
    expect(sent).toEqual([
      { name: 'ListUsersCommand', input: { UserPoolId: POOL, Filter: 'sub = "abc"', Limit: 1 } },
      { name: 'AdminDeleteUserCommand', input: { UserPoolId: POOL, Username: 'apple_001234.abc' } },
    ])
  })

  it('does nothing when no user has that sub', async () => {
    const { client, sent } = fakeClient([])
    await new CognitoIdentityProviderAdmin({ userPoolId: POOL }, client).deleteIdentity({
      issuer: ISSUER,
      subject: 'abc',
    })
    expect(sent.map((s) => s.name)).toEqual(['ListUsersCommand'])
  })

  it('ignores an identity from another issuer', async () => {
    const { client, sent } = fakeClient([{ Username: 'x' }])
    await new CognitoIdentityProviderAdmin({ userPoolId: POOL }, client).deleteIdentity({
      issuer: 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_Other',
      subject: 'abc',
    })
    expect(sent).toEqual([])
  })

  it('never builds a filter from a subject containing a quote', async () => {
    const { client, sent } = fakeClient([{ Username: 'x' }])
    await new CognitoIdentityProviderAdmin({ userPoolId: POOL }, client).deleteIdentity({
      issuer: ISSUER,
      subject: 'a" or sub ^= "',
    })
    expect(sent).toEqual([])
  })

  it('treats a user deleted in the meantime as done', async () => {
    const gone = new UserNotFoundException({ message: 'gone', $metadata: {} })
    const { client } = fakeClient([{ Username: 'x' }], gone)
    await expect(
      new CognitoIdentityProviderAdmin({ userPoolId: POOL }, client).deleteIdentity({ issuer: ISSUER, subject: 'abc' }),
    ).resolves.toBeUndefined()
  })

  it('lets other errors through (the caller logs them)', async () => {
    const { client } = fakeClient([{ Username: 'x' }], new Error('throttled'))
    await expect(
      new CognitoIdentityProviderAdmin({ userPoolId: POOL }, client).deleteIdentity({ issuer: ISSUER, subject: 'abc' }),
    ).rejects.toThrow('throttled')
  })
})

describe('createIdentityProviderAdmin', () => {
  it('uses Cognito when a user pool id is set', () => {
    expect(createIdentityProviderAdmin(POOL)).toBeInstanceOf(CognitoIdentityProviderAdmin)
  })

  it('does nothing when no user pool is set (local runs and tests)', async () => {
    const admin = createIdentityProviderAdmin(undefined)
    expect(admin).toBeInstanceOf(NoopIdentityProviderAdmin)
    await expect(admin.deleteIdentity({ issuer: ISSUER, subject: 'abc' })).resolves.toBeUndefined()
  })
})

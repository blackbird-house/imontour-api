/**
 * Cognito adapter for IdentityProviderAdmin: deletes the user-pool user when an account is deleted.
 * The SDK client is loaded on first use, not when the module loads: every HTTP function bundles the composition
 * root, and only account deletion needs Cognito, so the other functions never load it at cold start.
 */

import type { CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider'
import type { Identity } from '../../domain/users/User.js'
import type { IdentityProviderAdmin } from '../../application/ports/IdentityProviderAdmin.js'
import { NoopIdentityProviderAdmin } from './NoopIdentityProviderAdmin.js'

/** Cognito subs are UUIDs; anything else is not ours and never goes into a ListUsers filter. */
const COGNITO_SUB = /^[0-9A-Za-z-]{1,128}$/

export class CognitoIdentityProviderAdmin implements IdentityProviderAdmin {
  private readonly issuer: string
  private readonly region: string
  private client: CognitoIdentityProviderClient | undefined

  constructor(
    private readonly config: { userPoolId: string },
    client?: CognitoIdentityProviderClient,
  ) {
    this.region = config.userPoolId.split('_')[0]!
    this.issuer = `https://cognito-idp.${this.region}.amazonaws.com/${config.userPoolId}`
    this.client = client
  }

  async deleteIdentity(identity: Identity): Promise<void> {
    if (identity.issuer !== this.issuer || !COGNITO_SUB.test(identity.subject)) return

    const { AdminDeleteUserCommand, CognitoIdentityProviderClient, ListUsersCommand, UserNotFoundException } =
      await import('@aws-sdk/client-cognito-identity-provider')
    this.client ??= new CognitoIdentityProviderClient({ region: this.region })

    // ListUsers, not AdminGetUser: it does not count the user as active this month.
    const { Users } = await this.client.send(
      new ListUsersCommand({ UserPoolId: this.config.userPoolId, Filter: `sub = "${identity.subject}"`, Limit: 1 }),
    )
    const username = Users?.[0]?.Username
    if (!username) return

    try {
      await this.client.send(new AdminDeleteUserCommand({ UserPoolId: this.config.userPoolId, Username: username }))
    } catch (err) {
      if (!(err instanceof UserNotFoundException)) throw err
    }
  }
}

/**
 * The users function's provider cleanup: the Cognito adapter when a user pool is configured (`USER_POOL_ID`,
 * set by template.yaml), otherwise a no-op (local runs and tests have no pool).
 */
export function createIdentityProviderAdmin(
  userPoolId: string | undefined,
  client?: CognitoIdentityProviderClient,
): IdentityProviderAdmin {
  return userPoolId ? new CognitoIdentityProviderAdmin({ userPoolId }, client) : new NoopIdentityProviderAdmin()
}

/** Cognito adapter for IdentityProviderAdmin: deletes the user-pool user when an account is deleted. */

import {
  AdminDeleteUserCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
  UserNotFoundException,
} from '@aws-sdk/client-cognito-identity-provider'
import type { Identity } from '../../domain/users/User.js'
import type { IdentityProviderAdmin } from '../../application/ports/IdentityProviderAdmin.js'
import { NoopIdentityProviderAdmin } from './NoopIdentityProviderAdmin.js'

/** Cognito subs are UUIDs; anything else is not ours and never goes into a ListUsers filter. */
const COGNITO_SUB = /^[0-9A-Za-z-]{1,128}$/

export class CognitoIdentityProviderAdmin implements IdentityProviderAdmin {
  private readonly issuer: string
  private readonly client: CognitoIdentityProviderClient

  constructor(
    private readonly config: { userPoolId: string },
    client?: CognitoIdentityProviderClient,
  ) {
    const region = config.userPoolId.split('_')[0]
    this.issuer = `https://cognito-idp.${region}.amazonaws.com/${config.userPoolId}`
    this.client = client ?? new CognitoIdentityProviderClient({ region })
  }

  async deleteIdentity(identity: Identity): Promise<void> {
    if (identity.issuer !== this.issuer || !COGNITO_SUB.test(identity.subject)) return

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

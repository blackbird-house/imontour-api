/** Driven port: revokes a Sign in with Apple grant when a user deletes their account. */
export interface AppleTokenRevoker {
  /** Exchanges the authorization code the app sent and revokes the resulting token. */
  revoke(authorizationCode: string): Promise<void>
}

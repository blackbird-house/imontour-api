/**
 * Driven port: makes a provider ID token single-use for sign-in. `claim` returns true the first time a
 * token is seen and false on every later attempt, so a leaked token can't be replayed.
 */
export interface UsedTokenStore {
  claim(token: string): Promise<boolean>
}

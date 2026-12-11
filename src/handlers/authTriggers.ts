/**
 * Cognito Lambda triggers for native Sign in with Apple and Google (custom auth).
 * The app signs in natively, then proves the account to Cognito with the provider's ID token:
 * - pre sign-up: only the owner of `apple_<sub>` / `google_<sub>` can create that user;
 * - define / create / verify auth challenge: one challenge, answered with a fresh provider token,
 *   which is then used up (UsedTokenStore), so a leaked token can't be replayed.
 * Design: docs/superpowers/specs/2026-12-11-native-social-sign-in-design.md.
 */

import {
  ProviderKeysUnavailable,
  ProviderTokenRejected,
  ProviderTokenVerifier,
  parseUsername,
  type ProviderIdentity,
} from '../adapters/auth/ProviderTokenVerifier.js'
import type { UsedTokenStore } from '../application/ports/UsedTokenStore.js'
import { createDynamoClient } from '../adapters/dynamo/client.js'
import { DynamoUsedTokenStore } from '../adapters/dynamo/DynamoUsedTokenStore.js'

/** The fields of the Cognito trigger events this handler reads and writes. */
export type CognitoTriggerEvent = {
  triggerSource: string
  userName: string
  request: {
    userAttributes?: Record<string, string>
    validationData?: Record<string, string>
    clientMetadata?: Record<string, string>
    session?: Array<{ challengeName: string; challengeResult: boolean }>
    challengeAnswer?: string
    userNotFound?: boolean
  }
  response: Record<string, unknown>
}

/** The only message Cognito passes back to the app: never says which check failed. */
const FAILED = 'Sign-in failed'

function reject(reason: string): never {
  console.warn(`auth trigger rejected: ${reason}`)
  throw new Error(FAILED)
}

/** Verifies `token` for the account named by `userName`. Returns null for a bad token; throws if keys are down. */
async function identityFor(
  verifier: ProviderTokenVerifier,
  userName: string,
  token: string | undefined,
): Promise<ProviderIdentity | null> {
  const account = parseUsername(userName)
  if (!account) {
    console.warn('auth trigger: not a provider username')
    return null
  }
  if (!token) {
    console.warn('auth trigger: no provider token')
    return null
  }
  try {
    const identity = await verifier.verify(account.provider, token)
    if (identity.subject !== account.subject) {
      console.warn('auth trigger: subject mismatch')
      return null
    }
    return identity
  } catch (err) {
    if (err instanceof ProviderKeysUnavailable) {
      console.error(`auth trigger: ${account.provider} keys unavailable`)
      throw new Error(FAILED, { cause: err })
    }
    if (err instanceof ProviderTokenRejected) {
      console.warn(`auth trigger: token rejected (${err.message})`)
      return null
    }
    throw err
  }
}

/** True when the token has not signed in before. A store failure fails the sign-in (closed). */
async function firstUse(usedTokens: UsedTokenStore, token: string): Promise<boolean> {
  let first: boolean
  try {
    first = await usedTokens.claim(token)
  } catch (err) {
    console.error('auth trigger: used-token store unavailable')
    throw new Error(FAILED, { cause: err })
  }
  if (!first) console.warn('auth trigger: provider token already used')
  return first
}

export function createHandler(verifier: ProviderTokenVerifier, usedTokens: UsedTokenStore) {
  return async (event: CognitoTriggerEvent): Promise<CognitoTriggerEvent> => {
    const { request, response } = event
    switch (event.triggerSource) {
      case 'PreSignUp_SignUp': {
        const identity = await identityFor(verifier, event.userName, request.validationData?.token)
        if (!identity) reject('pre sign-up: invalid provider token')
        const email = request.userAttributes?.email
        if (email !== undefined && email.toLowerCase() !== identity.email?.toLowerCase()) {
          reject('pre sign-up: email differs from the token')
        }
        response.autoConfirmUser = true
        response.autoVerifyEmail = email !== undefined && identity.emailVerified
        return event
      }
      case 'DefineAuthChallenge_Authentication': {
        const session = request.session ?? []
        const first = session[0]
        response.issueTokens = false
        response.failAuthentication = false
        if (request.userNotFound) {
          response.failAuthentication = true
        } else if (session.length === 0) {
          response.challengeName = 'CUSTOM_CHALLENGE'
        } else if (session.length === 1 && first?.challengeName === 'CUSTOM_CHALLENGE' && first.challengeResult) {
          response.issueTokens = true
        } else {
          response.failAuthentication = true
        }
        return event
      }
      case 'CreateAuthChallenge_Authentication':
        response.publicChallengeParameters = {}
        response.privateChallengeParameters = {}
        response.challengeMetadata = 'PROVIDER_TOKEN'
        return event
      case 'VerifyAuthChallengeResponse_Authentication': {
        const token = request.challengeAnswer
        const valid = (await identityFor(verifier, event.userName, token)) !== null
        // Sign-up does not use the token up: the app answers this challenge with the same one.
        response.answerCorrect = valid && (await firstUse(usedTokens, token!))
        return event
      }
      default:
        if (event.triggerSource.startsWith('PreSignUp_')) reject(`${event.triggerSource} not allowed`)
        return event
    }
  }
}

function audiences(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

export const handler = createHandler(
  new ProviderTokenVerifier({
    appleAudiences: audiences(process.env.APPLE_AUDIENCES),
    googleAudiences: audiences(process.env.GOOGLE_AUDIENCES),
  }),
  new DynamoUsedTokenStore(createDynamoClient(), process.env.DYNAMODB_TABLE ?? ''),
)

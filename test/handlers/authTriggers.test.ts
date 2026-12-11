import { SignJWT, generateKeyPair, type CryptoKey } from 'jose'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { ProviderTokenVerifier } from '../../src/adapters/auth/ProviderTokenVerifier.js'
import { createHandler, type CognitoTriggerEvent } from '../../src/handlers/authTriggers.js'
import type { UsedTokenStore } from '../../src/application/ports/UsedTokenStore.js'
import { DynamoUsedTokenStore } from '../../src/adapters/dynamo/DynamoUsedTokenStore.js'
import { FakeDynamo } from '../helpers/fakeDynamo.js'

const APPLE_AUD = 'com.example.imontour'
const GOOGLE_AUD = '123-abc.apps.googleusercontent.com'
const SUB = '001234.abc'

let privateKey: CryptoKey
let publicKey: CryptoKey

beforeAll(async () => {
  ;({ privateKey, publicKey } = await generateKeyPair('RS256'))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

function appleToken(claims: Record<string, unknown> = {}, sub = SUB): Promise<string> {
  return new SignJWT({ email: 'a@example.com', email_verified: 'true', ...claims })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer('https://appleid.apple.com')
    .setAudience(APPLE_AUD)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(privateKey)
}

function googleToken(sub = SUB): Promise<string> {
  return new SignJWT({ email: 'g@gmail.com', email_verified: true })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer('https://accounts.google.com')
    .setAudience(GOOGLE_AUD)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(privateKey)
}

/** In-memory UsedTokenStore: first claim of a token wins. */
class MemoryUsedTokens implements UsedTokenStore {
  readonly seen = new Set<string>()
  async claim(token: string): Promise<boolean> {
    if (this.seen.has(token)) return false
    this.seen.add(token)
    return true
  }
}

function makeHandler(
  appleKey: () => Promise<CryptoKey> = async () => publicKey,
  usedTokens: UsedTokenStore = new MemoryUsedTokens(),
) {
  return createHandler(
    new ProviderTokenVerifier({
      appleAudiences: [APPLE_AUD],
      googleAudiences: [GOOGLE_AUD],
      keys: { apple: appleKey, google: async () => publicKey },
    }),
    usedTokens,
  )
}

function event(triggerSource: string, userName: string, request: Record<string, unknown>): CognitoTriggerEvent {
  return { triggerSource, userName, request, response: {} } as CognitoTriggerEvent
}

const signUp = (userName: string, token: string | undefined, email?: string) =>
  event('PreSignUp_SignUp', userName, {
    userAttributes: email === undefined ? {} : { email },
    validationData: token === undefined ? undefined : { provider: 'apple', token },
  })

describe('pre sign-up', () => {
  it('confirms the user and verifies a matching verified email', async () => {
    const out = await makeHandler()(signUp(`apple_${SUB}`, await appleToken(), 'A@example.com'))
    expect(out.response).toMatchObject({ autoConfirmUser: true, autoVerifyEmail: true })
  })

  it('does not verify an unverified email', async () => {
    const out = await makeHandler()(
      signUp(`apple_${SUB}`, await appleToken({ email_verified: false }), 'a@example.com'),
    )
    expect(out.response).toMatchObject({ autoConfirmUser: true, autoVerifyEmail: false })
  })

  it('confirms a user without an email attribute', async () => {
    const out = await makeHandler()(signUp(`apple_${SUB}`, await appleToken()))
    expect(out.response).toMatchObject({ autoConfirmUser: true, autoVerifyEmail: false })
  })

  it('rejects a username that is not the token subject', async () => {
    await expect(makeHandler()(signUp('apple_other', await appleToken()))).rejects.toThrow('Sign-in failed')
  })

  it('rejects an email attribute that differs from the token email', async () => {
    await expect(makeHandler()(signUp(`apple_${SUB}`, await appleToken(), 'x@evil.test'))).rejects.toThrow(
      'Sign-in failed',
    )
  })

  it('rejects a Google token under an apple_ username', async () => {
    await expect(makeHandler()(signUp(`apple_${SUB}`, await googleToken()))).rejects.toThrow('Sign-in failed')
  })

  it('rejects a username that is not a provider username', async () => {
    await expect(makeHandler()(signUp('someone@example.com', await appleToken()))).rejects.toThrow('Sign-in failed')
  })

  it.each([undefined, ''])('rejects missing validation data (%j)', async (token) => {
    await expect(makeHandler()(signUp(`apple_${SUB}`, token))).rejects.toThrow('Sign-in failed')
  })

  it('rejects admin-created users', async () => {
    const e = event('PreSignUp_AdminCreateUser', `apple_${SUB}`, { userAttributes: {} })
    await expect(makeHandler()(e)).rejects.toThrow('Sign-in failed')
  })

  it('fails generically when Apple keys are unavailable', async () => {
    const h = makeHandler(async () => {
      throw new TypeError('fetch failed')
    })
    await expect(h(signUp(`apple_${SUB}`, await appleToken()))).rejects.toThrow('Sign-in failed')
  })
})

describe('define auth challenge', () => {
  const define = (session: unknown[], userNotFound = false) =>
    makeHandler()(event('DefineAuthChallenge_Authentication', `apple_${SUB}`, { session, userNotFound }))

  it('issues a custom challenge first', async () => {
    const out = await define([])
    expect(out.response).toMatchObject({
      challengeName: 'CUSTOM_CHALLENGE',
      issueTokens: false,
      failAuthentication: false,
    })
  })

  it('issues tokens after one correct answer', async () => {
    const out = await define([{ challengeName: 'CUSTOM_CHALLENGE', challengeResult: true }])
    expect(out.response).toMatchObject({ issueTokens: true, failAuthentication: false })
  })

  it('fails after a wrong answer', async () => {
    const out = await define([{ challengeName: 'CUSTOM_CHALLENGE', challengeResult: false }])
    expect(out.response).toMatchObject({ issueTokens: false, failAuthentication: true })
  })

  it('fails an unknown user', async () => {
    const out = await define([], true)
    expect(out.response).toMatchObject({ issueTokens: false, failAuthentication: true })
  })

  it('fails anything else (a password step, two rounds)', async () => {
    const out = await define([
      { challengeName: 'CUSTOM_CHALLENGE', challengeResult: false },
      { challengeName: 'CUSTOM_CHALLENGE', challengeResult: true },
    ])
    expect(out.response).toMatchObject({ issueTokens: false, failAuthentication: true })
    const srp = await define([{ challengeName: 'PASSWORD_VERIFIER', challengeResult: true }])
    expect(srp.response).toMatchObject({ issueTokens: false, failAuthentication: true })
  })
})

describe('create auth challenge', () => {
  it('sends no secret', async () => {
    const out = await makeHandler()(event('CreateAuthChallenge_Authentication', `apple_${SUB}`, { session: [] }))
    expect(out.response).toEqual({
      publicChallengeParameters: {},
      privateChallengeParameters: {},
      challengeMetadata: 'PROVIDER_TOKEN',
    })
  })
})

describe('verify auth challenge response', () => {
  const verify = (userName: string, challengeAnswer: string) =>
    makeHandler()(event('VerifyAuthChallengeResponse_Authentication', userName, { challengeAnswer }))

  it('accepts the token of the same account', async () => {
    expect((await verify(`apple_${SUB}`, await appleToken())).response.answerCorrect).toBe(true)
    expect((await verify(`google_${SUB}`, await googleToken())).response.answerCorrect).toBe(true)
  })

  it("refuses another account's token", async () => {
    expect((await verify(`apple_${SUB}`, await appleToken({}, 'someone.else'))).response.answerCorrect).toBe(false)
  })

  it('refuses a token of the other provider', async () => {
    expect((await verify(`apple_${SUB}`, await googleToken())).response.answerCorrect).toBe(false)
  })

  it('refuses garbage and an empty answer', async () => {
    expect((await verify(`apple_${SUB}`, 'garbage')).response.answerCorrect).toBe(false)
    expect((await verify(`apple_${SUB}`, '')).response.answerCorrect).toBe(false)
  })

  it('refuses an expired token', async () => {
    const now = Math.floor(Date.now() / 1000)
    const expired = await new SignJWT({})
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer('https://appleid.apple.com')
      .setAudience(APPLE_AUD)
      .setSubject(SUB)
      .setIssuedAt(now - 300)
      .setExpirationTime(now - 120)
      .sign(privateKey)
    expect((await verify(`apple_${SUB}`, expired)).response.answerCorrect).toBe(false)
  })
})

describe('single-use tokens', () => {
  const verifyEvent = (token: string) =>
    event('VerifyAuthChallengeResponse_Authentication', `apple_${SUB}`, { challengeAnswer: token })

  it('refuses a token that was already used to sign in', async () => {
    const h = makeHandler()
    const token = await appleToken()
    expect((await h(verifyEvent(token))).response.answerCorrect).toBe(true)
    expect((await h(verifyEvent(token))).response.answerCorrect).toBe(false)
  })

  it('does not use up the token at sign-up, so the same token can then sign in once', async () => {
    const used = new MemoryUsedTokens()
    const h = makeHandler(undefined, used)
    const token = await appleToken()
    await h(signUp(`apple_${SUB}`, token))
    expect(used.seen.size).toBe(0)
    expect((await h(verifyEvent(token))).response.answerCorrect).toBe(true)
  })

  it('does not record a token that failed verification', async () => {
    const used = new MemoryUsedTokens()
    await makeHandler(undefined, used)(verifyEvent(await appleToken({}, 'someone.else')))
    expect(used.seen.size).toBe(0)
  })

  it('refuses a re-encoded copy of a used token end to end (real verifier and DynamoDB store)', async () => {
    const h = makeHandler(undefined, new DynamoUsedTokenStore(new FakeDynamo().client, 'imontour-test'))
    const token = await appleToken()
    expect((await h(verifyEvent(token))).response.answerCorrect).toBe(true)
    expect((await h(verifyEvent(`${token}==`))).response.answerCorrect).toBe(false)
  })

  it('fails closed with the generic error when the store is unavailable', async () => {
    const broken: UsedTokenStore = { claim: () => Promise.reject(new Error('throttled')) }
    await expect(makeHandler(undefined, broken)(verifyEvent(await appleToken()))).rejects.toThrow('Sign-in failed')
  })
})

describe('handler', () => {
  it('recovers after a key outage', async () => {
    let down = true
    const h = makeHandler(async () => {
      if (down) throw new TypeError('fetch failed')
      return publicKey
    })
    await expect(h(signUp(`apple_${SUB}`, await appleToken()))).rejects.toThrow('Sign-in failed')
    down = false
    const out = await h(signUp(`apple_${SUB}`, await appleToken()))
    expect(out.response).toMatchObject({ autoConfirmUser: true })
  })

  it('returns unknown trigger events unchanged', async () => {
    const e = event('PostConfirmation_ConfirmSignUp', `apple_${SUB}`, {})
    expect(await makeHandler()(e)).toEqual(e)
  })
})

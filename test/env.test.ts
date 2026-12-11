import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig } from '../src/env.js'

const base = {
  APP_ENV: 'dev',
  DYNAMODB_TABLE: 'imontour-dev',
  AUTH_ISSUER: 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_abc',
  AUTH_AUDIENCE: 'client-id',
  AUTH_JWKS_URL: 'https://cognito-idp.eu-north-1.amazonaws.com/eu-north-1_abc/.well-known/jwks.json',
}

describe('loadConfig', () => {
  it('parses a valid dev env with defaults', () => {
    const c = loadConfig(base)
    expect(c.appEnv).toBe('dev')
    expect(c.port).toBe(3000)
    expect(c.dynamoTable).toBe('imontour-dev')
    expect(c.configFile).toBe('config/remote-config.json')
    expect(c.auth).toEqual({
      issuer: base.AUTH_ISSUER,
      audience: 'client-id',
      jwksUrl: base.AUTH_JWKS_URL,
      jwtSecret: undefined,
    })
    expect(c.apple).toBeUndefined()
    expect(c.adminApiKey).toBeUndefined()
  })

  it('accepts overrides and an HS secret', () => {
    const c = loadConfig({
      ...base,
      AUTH_JWKS_URL: undefined,
      AUTH_JWT_SECRET: 's3cret',
      PORT: '8080',
      CONFIG_FILE: 'x.json',
    })
    expect(c.port).toBe(8080)
    expect(c.configFile).toBe('x.json')
    expect(c.auth.jwtSecret).toBe('s3cret')
    expect(c.auth.jwksUrl).toBeUndefined()
  })

  it('enables the admin routes only with a long enough ADMIN_API_KEY', () => {
    expect(loadConfig({ ...base, ADMIN_API_KEY: 'a'.repeat(32) }).adminApiKey).toBe('a'.repeat(32))
    expect(() => loadConfig({ ...base, ADMIN_API_KEY: 'short' })).toThrow(/ADMIN_API_KEY/)
  })

  it('loads Apple revoke credentials only when all four are set', () => {
    const apple = { APPLE_TEAM_ID: 'T', APPLE_KEY_ID: 'K', APPLE_PRIVATE_KEY: 'pem', APPLE_CLIENT_ID: 'com.x' }
    expect(loadConfig({ ...base, ...apple }).apple).toEqual({
      teamId: 'T',
      keyId: 'K',
      privateKey: 'pem',
      clientId: 'com.x',
    })
    expect(() => loadConfig({ ...base, ...apple, APPLE_KEY_ID: undefined })).toThrow(/must be set together/)
  })

  it('loads APNs credentials only when all four are set', () => {
    const apns = { APNS_TEAM_ID: 'T', APNS_KEY_ID: 'K', APNS_PRIVATE_KEY: 'pem', APNS_TOPICS: 'com.x' }
    expect(loadConfig(base).apns).toBeUndefined()
    expect(loadConfig({ ...base, ...apns }).apns).toEqual({
      teamId: 'T',
      keyId: 'K',
      privateKey: 'pem',
      topics: ['com.x'],
    })
    expect(loadConfig({ ...base, ...apns, APNS_TOPICS: ' com.x , com.x.staging ,' }).apns?.topics).toEqual([
      'com.x',
      'com.x.staging',
    ])
    expect(() => loadConfig({ ...base, ...apns, APNS_TOPICS: ' , ' })).toThrow(/APNS_TOPICS/)
    expect(() => loadConfig({ ...base, ...apns, APNS_TOPICS: undefined })).toThrow(/APNS_.* must be set together/)
    expect(() => loadConfig({ ...base, APNS_KEY_ID: 'K' })).toThrow(/must be set together/)
  })

  it.each(['DYNAMODB_TABLE', 'AUTH_ISSUER', 'AUTH_AUDIENCE'])('throws naming %s when missing', (name) => {
    expect(() => loadConfig({ ...base, [name]: undefined })).toThrow(new RegExp(`^${name}:`))
  })

  it('throws a ConfigError', () => {
    expect(() => loadConfig({})).toThrow(ConfigError)
  })

  it('rejects an unknown APP_ENV', () => {
    expect(() => loadConfig({ ...base, APP_ENV: 'production' })).toThrow(/APP_ENV/)
  })

  it('rejects an invalid PORT', () => {
    expect(() => loadConfig({ ...base, PORT: 'abc' })).toThrow(/PORT/)
  })

  it('rejects both JWKS url and JWT secret', () => {
    expect(() => loadConfig({ ...base, AUTH_JWT_SECRET: 's' })).toThrow(/mutually exclusive/)
  })

  it('rejects neither JWKS url nor JWT secret', () => {
    expect(() => loadConfig({ ...base, AUTH_JWKS_URL: undefined })).toThrow(/AUTH_JWKS_URL or AUTH_JWT_SECRET/)
  })

  it('treats empty strings as unset', () => {
    const c = loadConfig({ ...base, ADMIN_API_KEY: '', APPLE_TEAM_ID: '', AUTH_JWT_SECRET: '' })
    expect(c.adminApiKey).toBeUndefined()
    expect(c.apple).toBeUndefined()
    expect(c.auth.jwtSecret).toBeUndefined()
  })

  it('reads the user pool whose users DELETE /v1/me deletes', () => {
    expect(loadConfig(base).userPoolId).toBeUndefined()
    expect(loadConfig({ ...base, USER_POOL_ID: 'eu-north-1_AbC123' }).userPoolId).toBe('eu-north-1_AbC123')
    expect(loadConfig({ ...base, USER_POOL_ID: '' }).userPoolId).toBeUndefined()
  })

  it('rejects a USER_POOL_ID that is not a pool id', () => {
    expect(() => loadConfig({ ...base, USER_POOL_ID: 'arn:aws:cognito-idp:eu-north-1:1:userpool/x' })).toThrow(
      /USER_POOL_ID/,
    )
  })
})

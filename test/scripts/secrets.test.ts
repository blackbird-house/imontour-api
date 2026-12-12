import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { encryptionProblems, planSecrets, SECRET_NAMES } from '../../scripts/lib/secrets.js'
import { ADMIN_SECRETS, USERS_SECRETS } from '../../src/handlers/container.js'

const apple = {
  'apple/team-id': 'TEAM123456',
  'apple/key-id': 'KEY1234567',
  'apple/private-key': '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----',
  'apple/client-id': 'com.example.app',
}
const apns = {
  'apns/team-id': 'TEAM123456',
  'apns/key-id': 'KEY7654321',
  'apns/private-key': '-----BEGIN PRIVATE KEY-----\ndef\n-----END PRIVATE KEY-----',
  'apns/topics': 'com.example.app',
}
const adminKey = 'k'.repeat(32)

describe('SECRET_NAMES', () => {
  it('is exactly what the functions read from SSM, so the script cannot write a name nobody reads', () => {
    expect([...SECRET_NAMES].sort()).toEqual([...Object.keys(USERS_SECRETS), ...Object.keys(ADMIN_SECRETS)].sort())
  })
})

describe('planSecrets', () => {
  it('turns each secret into a SecureString put under /imontour/<stage>/, sorted by name', () => {
    const puts = planSecrets('dev', { 'admin-api-key': adminKey, ...apns })
    expect(puts.map((p) => p.Name)).toEqual([
      '/imontour/dev/admin-api-key',
      '/imontour/dev/apns/key-id',
      '/imontour/dev/apns/private-key',
      '/imontour/dev/apns/team-id',
      '/imontour/dev/apns/topics',
    ])
    expect(puts[0]).toEqual({
      Name: '/imontour/dev/admin-api-key',
      Value: adminKey,
      Type: 'SecureString',
      Tier: 'Standard',
      Overwrite: true,
    })
  })

  it('accepts an empty file (nothing to write)', () => {
    expect(planSecrets('prod', {})).toEqual([])
  })

  it('rejects an unknown stage', () => {
    expect(() => planSecrets('qa', {})).toThrow(/stage/)
  })

  it('rejects a name no function reads', () => {
    expect(() => planSecrets('dev', { 'apple/teamid': 'x' })).toThrow(/apple\/teamid/)
  })

  it('rejects a value that is not a non-empty string', () => {
    expect(() => planSecrets('dev', { ...apple, 'apple/key-id': '' })).toThrow(/apple\/key-id/)
    expect(() => planSecrets('dev', { ...apple, 'apple/key-id': 42 })).toThrow(/apple\/key-id/)
  })

  it('needs all four apple/* or none, and all four apns/* or none', () => {
    expect(() => planSecrets('dev', { 'apple/team-id': 'T' })).toThrow(/apple/)
    const { 'apns/topics': _, ...threeApns } = apns
    expect(() => planSecrets('dev', threeApns)).toThrow(/apns/)
    expect(planSecrets('dev', { ...apple, ...apns })).toHaveLength(8)
  })

  it('needs an admin key of at least 32 characters', () => {
    expect(() => planSecrets('dev', { 'admin-api-key': 'short' })).toThrow(/32/)
  })

  it('rejects anything but a mapping', () => {
    expect(() => planSecrets('dev', null)).toThrow()
    expect(() => planSecrets('dev', ['x'])).toThrow()
  })
})

describe('encryptionProblems', () => {
  const encrypted = [
    'admin-api-key: ENC[AES256_GCM,data:abc,iv:def,tag:ghi,type:str]',
    'sops:',
    '    age:',
    '        - recipient: age1xyz',
    '          enc: |',
    '            -----BEGIN AGE ENCRYPTED FILE-----',
    '    mac: ENC[AES256_GCM,data:x,iv:y,tag:z,type:str]',
    '    version: 3.13.3',
  ].join('\n')

  it('passes a SOPS file whose values are all encrypted', () => {
    expect(encryptionProblems(encrypted)).toEqual([])
  })

  it('flags a plain value', () => {
    expect(encryptionProblems(encrypted.replace(/^admin-api-key: .*$/m, 'admin-api-key: plain'))).toEqual([
      'admin-api-key is not encrypted',
    ])
  })

  it('flags a file without SOPS metadata', () => {
    expect(encryptionProblems('admin-api-key: plain\n')).toContain('no sops metadata')
  })
})

describe('secrets/', () => {
  // The guard the plan asks for (5.1): nothing under secrets/ is committed in the clear.
  const dir = 'secrets'
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f !== 'README.md') : []

  it('holds only <env>.enc.yaml files', () => {
    for (const f of files) expect(f).toMatch(/^(dev|staging|prod)\.enc\.yaml$/)
  })

  it.each(files.length ? files : ['(none)'])('%s is encrypted', (f) => {
    if (f === '(none)') return
    expect(encryptionProblems(readFileSync(`${dir}/${f}`, 'utf8'))).toEqual([])
  })
})

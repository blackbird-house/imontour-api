import { describe, expect, it } from 'vitest'
import { localizedText, matchesAudience, type AudienceMember } from '../../../src/domain/push/Announcement.js'

const member = (over: Partial<AudienceMember> = {}): AudienceMember => ({
  installId: 'i',
  userId: 'u',
  platform: 'ios',
  appVersion: '1.2.0',
  locale: 'pt-BR',
  ...over,
})

describe('matchesAudience', () => {
  it('lets everyone through without filters', () => {
    expect(matchesAudience(member(), {})).toBe(true)
  })

  it('filters by platform', () => {
    expect(matchesAudience(member(), { platforms: ['ios', 'ipados'] })).toBe(true)
    expect(matchesAudience(member(), { platforms: ['macos'] })).toBe(false)
  })

  it('compares app versions number by number, not as text', () => {
    expect(matchesAudience(member({ appVersion: '1.10.0' }), { minAppVersion: '1.9' })).toBe(true)
    expect(matchesAudience(member({ appVersion: '1.2' }), { minAppVersion: '1.2.0' })).toBe(true)
    expect(matchesAudience(member({ appVersion: '1.1.9' }), { minAppVersion: '1.2' })).toBe(false)
    expect(matchesAudience(member({ appVersion: 'beta' }), { minAppVersion: '1.0' })).toBe(false)
  })

  it('matches a language and region filter against a tag that also names a script', () => {
    expect(matchesAudience(member({ locale: 'zh-Hant_TW' }), { locales: ['zh-TW'] })).toBe(true)
    expect(localizedText({ en: 'Hi', 'zh-TW': '嗨' }, 'zh-Hant-TW')).toBe('嗨')
  })

  it('matches a locale filter exactly or by its shorter forms, ignoring case', () => {
    expect(matchesAudience(member(), { locales: ['pt'] })).toBe(true)
    expect(matchesAudience(member(), { locales: ['PT-br'] })).toBe(true)
    expect(matchesAudience(member(), { locales: ['pt-PT', 'en'] })).toBe(false)
    expect(matchesAudience(member({ locale: 'pt' }), { locales: ['pt-BR'] })).toBe(false)
  })
})

describe('localizedText', () => {
  const texts = { en: 'Hello', 'pt-BR': 'Olá', 'zh-Hant': '哈囉' }

  it('takes the exact locale, then its shorter forms, then English', () => {
    expect(localizedText(texts, 'pt-BR')).toBe('Olá')
    expect(localizedText(texts, 'pt_br')).toBe('Olá')
    expect(localizedText(texts, 'zh-Hant-TW')).toBe('哈囉')
    expect(localizedText(texts, 'en-GB')).toBe('Hello')
    expect(localizedText(texts, 'fr-FR')).toBe('Hello')
  })
})

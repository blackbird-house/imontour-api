/**
 * An operator announcement (docs/push/decisions.md, decision 5): what it says, who it reaches and which words
 * each device gets. Pure rules, no I/O.
 */

import { DomainError } from '../shared/errors.js'
import type { DeviceInput } from '../devices/Device.js'

/** Words by BCP 47 tag; `en` is the fallback and always there. */
export type LocalizedText = { en: string } & Record<string, string>

export type AudienceFilters = {
  platforms?: DeviceInput['platform'][]
  /** Lowest `appVersion` that gets it. */
  minAppVersion?: string
  locales?: string[]
}

export type AnnouncementContent = AudienceFilters & { title: LocalizedText; body: LocalizedText }

export type Announcement = AnnouncementContent & { id: string; sendAt: Date }

/** One device that has announcements on: what the filters and the words need. */
export type AudienceMember = {
  installId: string
  userId: string
  platform: DeviceInput['platform']
  appVersion: string
  locale: string
}

/** One announcement per environment in this window. */
export const ANNOUNCEMENT_LIMIT_WINDOW_MS = 24 * 60 * 60 * 1000
/** The furthest ahead an announcement can be scheduled. */
export const ANNOUNCEMENT_MAX_AHEAD_MS = 30 * 24 * 60 * 60 * 1000
/** Stops being sent this long after `sendAt`, sent or not: old news is not worth a push. */
export const ANNOUNCEMENT_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000
/** How long the per-device "already sent" record is kept; longer than any announcement lives. */
export const ANNOUNCEMENT_SENT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export class InvalidAnnouncementError extends DomainError {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidAnnouncementError'
  }
}

/** `zh_Hant-TW` → `zh-hant-tw`, `zh-tw`, `zh-hant`, `zh`. */
function localeForms(locale: string): string[] {
  const parts = locale.replaceAll('_', '-').toLowerCase().split('-')
  const forms = parts.map((_, i) => parts.slice(0, parts.length - i).join('-'))
  const [language, script, region] = parts
  // A four-letter second part is a script: also try the tag without it.
  if (script?.length === 4 && region !== undefined) forms.splice(1, 0, `${language}-${region}`)
  return forms
}

/** The text for a device: its locale, then the locale's shorter forms, then English. */
export function localizedText(texts: LocalizedText, locale: string): string {
  const byTag = new Map(Object.entries(texts).map(([tag, text]) => [tag.replaceAll('_', '-').toLowerCase(), text]))
  for (const form of localeForms(locale)) {
    const found = byTag.get(form)
    if (found !== undefined) return found
  }
  return texts.en
}

/** Dot-separated numbers, missing parts as 0; a part that is not a number counts as 0. */
function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.split('.').map((p) => Number.parseInt(p, 10) || 0)
  const x = parts(a)
  const y = parts(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** Whether the device passes every filter given. A locale filter `pt` takes `pt-BR` too, not the other way round. */
export function matchesAudience(member: AudienceMember, filters: AudienceFilters): boolean {
  if (filters.platforms && !filters.platforms.includes(member.platform)) return false
  if (filters.minAppVersion && compareVersions(member.appVersion, filters.minAppVersion) < 0) return false
  if (filters.locales) {
    const wanted = new Set(filters.locales.map((l) => l.replaceAll('_', '-').toLowerCase()))
    if (!localeForms(member.locale).some((form) => wanted.has(form))) return false
  }
  return true
}

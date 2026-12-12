/**
 * The body of POST /v1/admin/announcements (docs/push/decisions.md, decision 5). Operator-only, so not part of
 * openapi.yaml. Strict: a misspelt filter is refused rather than ignored, which would reach every device.
 */

import { z } from './zod.js'
import { text } from './trip.js'
import { LOCALE, MAX_LOCALE_LENGTH } from './user.js'
import { MAX_APP_VERSION_LENGTH } from './device.js'

export const MAX_ANNOUNCEMENT_TITLE_LENGTH = 100
export const MAX_ANNOUNCEMENT_BODY_LENGTH = 500

const locale = text.max(MAX_LOCALE_LENGTH).regex(LOCALE, 'Expected a BCP 47 language tag such as en or pt-BR')

const localizedText = (max: number) => {
  const words = text.trim().min(1).max(max)
  return z
    .object({ en: words })
    .catchall(words)
    .superRefine((texts, ctx) => {
      for (const tag of Object.keys(texts)) {
        if (!locale.safeParse(tag).success) {
          ctx.addIssue({ code: 'custom', path: [tag], message: 'Expected a BCP 47 language tag such as en or pt-BR' })
        }
      }
    })
}

export const announcementRequest = z
  .strictObject({
    title: localizedText(MAX_ANNOUNCEMENT_TITLE_LENGTH),
    body: localizedText(MAX_ANNOUNCEMENT_BODY_LENGTH),
    platforms: z
      .array(z.enum(['ios', 'ipados', 'macos']))
      .min(1)
      .optional(),
    minAppVersion: z
      .string()
      .max(MAX_APP_VERSION_LENGTH)
      .regex(/^\d+(\.\d+){0,3}$/, 'Expected a version such as 1.2.0')
      .optional(),
    locales: z.array(locale).min(1).max(50).optional(),
    sendAt: z.iso.datetime({ offset: true }).optional(),
    // Required: a forgotten field must not mean "send to everyone".
    dryRun: z.boolean(),
  })
  .transform(({ sendAt, ...rest }) => ({ ...rest, ...(sendAt === undefined ? {} : { sendAt: new Date(sendAt) }) }))

import { z } from '@hono/zod-openapi'
import { text } from './trip.js'
import { LOCALE, MAX_LOCALE_LENGTH } from './user.js'

export const MAX_APNS_TOKEN_LENGTH = 200
export const MAX_BUNDLE_ID_LENGTH = 155
export const MAX_APP_VERSION_LENGTH = 32
export const MAX_TIME_ZONE_LENGTH = 64
export const MAX_PREFERENCES = 50
export const MAX_PREFERENCE_KEY_LENGTH = 64
export const MAX_PREFERENCE_STRING_LENGTH = 200
export const TRIP_START_LEAD_DAYS = [0, 1, 3, 7] as const

function isTimeZone(timeZone: string): boolean {
  // Intl also accepts UTC offsets such as +01:00, which Postgres reads with the opposite sign. IANA names only.
  if (/^[+-]/.test(timeZone)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone })
    return true
  } catch {
    return false
  }
}

const preferenceValue = z.union([z.boolean(), z.int(), text.max(MAX_PREFERENCE_STRING_LENGTH), z.null()])

const preferences = z
  .record(text.max(MAX_PREFERENCE_KEY_LENGTH), preferenceValue)
  .refine((p) => Object.keys(p).length <= MAX_PREFERENCES, `At most ${MAX_PREFERENCES} keys`)
  .superRefine((p, ctx) => {
    if ('tripStartLeadDays' in p && !(TRIP_START_LEAD_DAYS as readonly unknown[]).includes(p.tripStartLeadDays)) {
      ctx.addIssue({
        code: 'custom',
        // Relative to `preferences`, so the reported path is preferences.tripStartLeadDays.
        path: ['tripStartLeadDays'],
        message: `Expected one of ${TRIP_START_LEAD_DAYS.join(', ')}`,
      })
    }
  })
  .openapi({
    description:
      'Flat object of string to boolean, integer, string or null. Unknown keys are kept. ' +
      '`tripStartLeadDays`, when present, must be 0 (off), 1, 3 or 7.',
    example: {
      tripReminders: true,
      tripStartLeadDays: 3,
      announcements: false,
      localReminderTripId: null,
      localRemindersSyncedAt: '2026-12-01T09:30:00Z',
    },
  })

export const deviceInputSchema = z
  .object({
    apnsToken: z
      .string()
      .min(1)
      .max(MAX_APNS_TOKEN_LENGTH)
      .regex(/^[0-9a-fA-F]+$/, 'Expected a hex string')
      .openapi({ description: 'APNs device token, hex, as given by the system.', example: 'a1b2c3d4e5f6' }),
    bundleId: z
      .string()
      .min(1)
      .max(MAX_BUNDLE_ID_LENGTH)
      .regex(/^[A-Za-z0-9][A-Za-z0-9.-]*$/, 'Expected a bundle id such as com.example.app')
      .openapi({
        description:
          'Bundle id of the app build that registers. It is the `apns-topic` pushes are sent with, so a Staging ' +
          'token is never sent with the Production topic. When the server has a list of allowed bundle ids, one ' +
          'outside it is a 422.',
        example: 'com.blackbird.imontour.dev',
      }),
    apnsEnvironment: z
      .enum(['development', 'production'])
      .openapi({ description: '`development` for debug builds, `production` otherwise.', example: 'development' }),
    platform: z.enum(['ios', 'ipados', 'macos']).openapi({ example: 'ios' }),
    appVersion: text.min(1).max(MAX_APP_VERSION_LENGTH).openapi({ example: '0.7.0' }),
    locale: text
      .max(MAX_LOCALE_LENGTH)
      .regex(LOCALE, 'Expected a BCP 47 language tag such as en or en-GB')
      .openapi({ description: 'BCP 47 language tag.', example: 'en-GB' }),
    timeZone: text
      .max(MAX_TIME_ZONE_LENGTH)
      .refine(isTimeZone, 'Expected an IANA time zone such as Europe/London')
      .openapi({ description: 'IANA time zone.', example: 'Europe/London' }),
    lastActiveAt: z.iso.datetime().openapi({ example: '2026-12-01T09:30:00Z' }),
    preferences,
  })
  .openapi('DeviceInput')

export const deviceSchema = deviceInputSchema
  .extend({
    createdAt: z.iso.datetime().openapi({ example: '2026-12-01T09:30:00.000Z' }),
    updatedAt: z.iso.datetime().openapi({ example: '2026-12-01T09:30:00.000Z' }),
  })
  .openapi('Device')

export const installIdParamSchema = z.object({
  installId: z.uuid().openapi({
    param: { name: 'installId', in: 'path' },
    description: 'Random id the app makes once per install for push notifications.',
    example: '3f6c2a1e-8b4d-4c7a-9e2f-1a2b3c4d5e6f',
  }),
})

export type DeviceInput = z.infer<typeof deviceInputSchema>
export type Device = z.infer<typeof deviceSchema>

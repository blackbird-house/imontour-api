/** Device entity: one push registration per app install. Pure types, no I/O. */

/** A user keeps at most this many devices; registering another drops the least recently active. */
export const MAX_DEVICES_PER_USER = 20

export type DeviceInput = {
  apnsToken: string
  bundleId: string
  apnsEnvironment: 'development' | 'production'
  platform: 'ios' | 'ipados' | 'macos'
  appVersion: string
  locale: string
  timeZone: string
  lastActiveAt: string
  preferences: Record<string, boolean | number | string | null>
}

export type Device = DeviceInput & {
  createdAt: string
  updatedAt: string
}

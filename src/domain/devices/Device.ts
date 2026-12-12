/** Device entity: one push registration per app install. Pure types, no I/O. */

/** A user keeps at most this many devices; registering another drops the least recently active. */
export const MAX_DEVICES_PER_USER = 20

/**
 * A device not registered again for this long is removed (docs/push/decisions.md, decision 8). Counted from the
 * server's clock at the last upsert, not the app's `lastActiveAt`; the app upserts while it is used.
 */
export const DEVICE_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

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

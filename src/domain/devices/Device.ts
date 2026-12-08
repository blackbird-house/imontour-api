/** Device entity — used for APNs push notification registration. */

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

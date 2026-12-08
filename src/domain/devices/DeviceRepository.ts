/** Port: persistence contract for push notification devices. */

import type { Device, DeviceInput } from './Device.js'

export interface DeviceRepository {
  /** Idempotent upsert. Moves the record to this user if it belonged to another. */
  upsert(userId: string, installId: string, input: DeviceInput): Promise<Device>
  /** Idempotent: returns true whether or not the record existed. */
  remove(userId: string, installId: string): Promise<void>
}

/** Driven port: persistence contract for push notification devices. */

import type { Device, DeviceInput } from '../../domain/devices/Device.js'
import type { PushTarget } from '../../domain/devices/Push.js'

export interface DeviceRepository {
  /**
   * Creates or replaces the record for `installId` and gives it to `userId`, even when another
   * user held it (the same phone signed in to another account). Then trims the user to
   * `MAX_DEVICES_PER_USER`, dropping the least recently active, never this record.
   */
  upsert(userId: string, installId: string, input: DeviceInput): Promise<Device>
  /**
   * Deletes the record only when `userId` owns it; otherwise does nothing. With `ifToken` it also needs that
   * token to still be the stored one, so removing a dead token never deletes a record the app has just
   * re-registered with a fresh one.
   */
  remove(userId: string, installId: string, ifToken?: string): Promise<void>
  /** Null when there is no such record or `userId` does not own it. */
  getPushTarget(userId: string, installId: string): Promise<PushTarget | null>
  /** The record and where to send, strongly consistent. Null when there is no such record or `userId` does not own it. */
  get(userId: string, installId: string): Promise<{ device: Device; target: PushTarget } | null>
}

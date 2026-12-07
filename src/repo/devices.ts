import type { Db } from '../db/client.js'
import type { PushTarget } from '../push/types.js'
import type { Device, DeviceInput } from '../schemas/device.js'

export const MAX_DEVICES_PER_USER = 20

export interface DeviceRepo {
  /**
   * Creates or replaces the record for `installId` and gives it to `userId`, even when another
   * user held it. Then trims the user to `MAX_DEVICES_PER_USER`, dropping the least recently
   * active, never this record.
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
}

// Every column upsert writes; nullable in the table but always set through this repo.
type DeviceRow = {
  apns_token: string
  apns_environment: Device['apnsEnvironment']
  apns_topic: string
  platform: Device['platform']
  app_version: string
  locale: string
  time_zone: string
  last_active_at: Date
  preferences: Device['preferences']
  created_at: Date
  updated_at: Date
}

function toDevice(row: DeviceRow): Device {
  return {
    apnsToken: row.apns_token,
    bundleId: row.apns_topic,
    apnsEnvironment: row.apns_environment,
    platform: row.platform,
    appVersion: row.app_version,
    locale: row.locale,
    timeZone: row.time_zone,
    lastActiveAt: row.last_active_at.toISOString(),
    preferences: row.preferences,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

export function createDeviceRepo(db: Db, schema: string): DeviceRepo {
  const s = db(schema)

  return {
    async upsert(userId, installId, input) {
      return db.begin(async (tx) => {
        const [row] = await tx<DeviceRow[]>`
          insert into ${s}.devices (
            install_id, user_id, apns_token, apns_environment, apns_topic, platform,
            app_version, locale, time_zone, last_active_at, preferences)
          values (
            ${installId}, ${userId}, ${input.apnsToken}, ${input.apnsEnvironment}, ${input.bundleId}, ${input.platform},
            ${input.appVersion}, ${input.locale}, ${input.timeZone}, ${input.lastActiveAt},
            ${tx.json(input.preferences)})
          on conflict (install_id) do update set
            user_id = excluded.user_id,
            apns_token = excluded.apns_token,
            apns_environment = excluded.apns_environment,
            apns_topic = excluded.apns_topic,
            platform = excluded.platform,
            app_version = excluded.app_version,
            locale = excluded.locale,
            time_zone = excluded.time_zone,
            last_active_at = excluded.last_active_at,
            preferences = excluded.preferences,
            updated_at = now()
          returning apns_token, apns_environment, apns_topic, platform, app_version, locale, time_zone,
            last_active_at, preferences, created_at, updated_at`

        // Keep this record plus the most recently active others, up to the cap.
        await tx`
          delete from ${s}.devices where install_id in (
            select install_id from ${s}.devices
            where user_id = ${userId} and install_id <> ${installId}
            order by last_active_at desc, updated_at desc
            offset ${MAX_DEVICES_PER_USER - 1})`

        return toDevice(row!)
      })
    },

    async remove(userId, installId, ifToken) {
      const sameToken = ifToken === undefined ? db`` : db`and apns_token = ${ifToken}`
      await db`delete from ${s}.devices where install_id = ${installId} and user_id = ${userId} ${sameToken}`
    },

    async getPushTarget(userId, installId) {
      const rows = await db<PushTarget[]>`
        select apns_token as token, apns_environment as environment, apns_topic as topic
        from ${s}.devices where install_id = ${installId} and user_id = ${userId}`
      return rows[0] ?? null
    },
  }
}

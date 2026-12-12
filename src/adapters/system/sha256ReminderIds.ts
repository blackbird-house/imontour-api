/** Reminder ids: the first 32 characters of the key's SHA-256 in base64url (192 bits), valid as `apns-collapse-id`. */

import { createHash } from 'node:crypto'
import type { ReminderIds } from '../../application/push/ReminderLedger.js'

export const sha256ReminderIds: ReminderIds = {
  reminderId: (key) => createHash('sha256').update(key).digest('base64url').slice(0, 32),
}

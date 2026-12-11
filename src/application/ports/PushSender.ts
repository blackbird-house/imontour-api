/** Driven port: sends a push notification to one device. Implemented by adapters/push/ApnsSender. */

import type { PushMessage, PushResult, PushTarget } from '../../domain/devices/Push.js'

export interface PushSender {
  /** Never rejects: transport errors come back as `failed`. */
  send(target: PushTarget, message: PushMessage): Promise<PushResult>
}

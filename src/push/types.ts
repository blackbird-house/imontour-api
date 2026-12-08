/** Where to send: never log `token`. */
export type PushTarget = {
  token: string
  environment: 'development' | 'production'
  /** The app's bundle id the token was issued for; null when push was not configured at registration. */
  topic: string | null
}

export type PushMessage = {
  title: string
  body: string
  kind: string
  collapseId?: string
  expiresAt?: Date
}

export type PushResult =
  | { kind: 'delivered' }
  /** The token is dead (or not for this topic): the caller deletes the record. */
  | { kind: 'token_invalid'; reason: string }
  /** Retryable, or a problem on our side. */
  | { kind: 'failed'; status: number | null; reason: string }

export interface PushSender {
  /** Never rejects: transport errors come back as `failed`. */
  send(target: PushTarget, message: PushMessage): Promise<PushResult>
}

export type PushDeps = {
  /** Null when push is not configured. */
  sender: PushSender | null
  /** Bundle ids a device may register with (the topics this server sends for); null when push is not configured. */
  topics: readonly string[] | null
  testRouteEnabled: boolean
}

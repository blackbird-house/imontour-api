/** A push notification, where it goes and what came of sending it. Pure types, no transport. */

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

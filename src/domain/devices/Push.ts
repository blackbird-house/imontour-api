/** A push notification, where it goes and what came of sending it. Pure types, no transport. */

/** Where to send: never log `token`. */
export type PushTarget = {
  token: string
  environment: 'development' | 'production'
  /** The app's bundle id the token was issued for; null when push was not configured at registration. */
  topic: string | null
}

/** The alert text: literal, or the app's localization keys with their arguments (the app renders the words). */
export type PushAlert = { title: string; body: string } | { titleLocKey: string; locKey: string; locArgs: string[] }

export type PushMessage = PushAlert & {
  /** The payload's top-level `kind`, which the app switches on. */
  kind: string
  /** `aps.thread-id`: notifications with the same one are grouped. */
  threadId?: string
  /** Extra top-level payload keys (ids the app opens). Must not use `aps` or `kind`. */
  data?: Record<string, string>
  collapseId?: string
  expiresAt?: Date
}

export type PushResult =
  | { kind: 'delivered' }
  /** The token is dead (or not for this topic): the caller deletes the record. */
  | { kind: 'token_invalid'; reason: string }
  /** Retryable, or a problem on our side. */
  | { kind: 'failed'; status: number | null; reason: string }

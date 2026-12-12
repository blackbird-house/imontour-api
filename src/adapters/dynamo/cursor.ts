/**
 * The list cursor's encoding: a DynamoDB resume key (for the trips list, the lsi1 key `{pk, sk, lsi1sk}`) as base64url JSON.
 * Only this adapter knows the shape; the application passes the cursor around as an opaque string.
 */

import type { Cursor } from '../../application/shared/Page.js'

export function encodeCursor(payload: Record<string, unknown>): Cursor {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

/** The resume key in `cursor`, or null when it is not a cursor this adapter issued. */
export function decodeCursor(cursor: Cursor): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

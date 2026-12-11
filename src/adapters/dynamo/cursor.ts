/**
 * Opaque pagination cursor — base64url-encoded JSON.
 * The domain knows its shape; callers treat it as a string.
 */
export type Cursor = string

export function encodeCursor(payload: Record<string, unknown>): Cursor {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
}

export function decodeCursor(cursor: Cursor): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

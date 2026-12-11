/** ETag and If-Match for trip revisions, and If-None-Match for versioned documents (the remote config). */

/** Strong ETag for a trip revision, e.g. `"3"`. */
export function formatEtag(revision: number | string): string {
  return `"${revision}"`
}

/**
 * Parses If-Match → revision number, 'missing', or 'invalid'.
 * Accepts `"3"`, `3`, `W/"3"` (CDNs weaken ETags on compression).
 */
export function parseIfMatch(header: string | undefined): number | 'missing' | 'invalid' {
  if (header === undefined) return 'missing'
  const m = /^(?:(?:W\/)?"(\d+)"|(\d+))$/.exec(header.trim())
  const digits = m?.[1] ?? m?.[2]
  if (!digits) return 'invalid'
  const n = Number(digits)
  return Number.isSafeInteger(n) && n >= 1 ? n : 'invalid'
}

/** True when If-None-Match names `etag`: weak or strong, in a list, or `*`. */
export function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header) return false
  return header.split(',').some((p) => {
    const t = p.trim()
    return t === '*' || t.replace(/^W\//, '') === etag
  })
}

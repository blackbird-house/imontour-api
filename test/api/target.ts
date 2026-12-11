/**
 * Resolves what the black-box API suite talks to.
 *
 * - Local (default): `startLocalTarget` boots the real app on an ephemeral loopback port.
 * - Remote: API_BASE_URL + API_TEST_TOKEN (+ explicit API_TEST_ALLOW_REMOTE=1) point the suite at
 *   an already running server. Never aim it at production: it creates and deletes real trips.
 */

export type ApiTarget = {
  mode: 'local' | 'remote'
  baseUrl: string
  /** Token of the primary test user. */
  token: string
  /** Token of a second user, when available (always locally; optional remotely). */
  otherToken?: string
  /** Token of a throwaway user for DELETE /v1/me (local only). */
  disposableToken?: () => Promise<string>
  /** Token signed by the right key but already expired (local only). */
  expiredToken?: () => Promise<string>
  stop(): Promise<void>
}

export type RemoteTarget = { baseUrl: string; token: string; otherToken?: string }

const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\]|::1|.+\.localhost)$/i

/** Throws unless the URL is https or plain http to a loopback host. */
export function assertSafeRemoteUrl(raw: string): URL {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`API_BASE_URL is not a valid URL: ${raw}`)
  }
  const loopback = LOOPBACK.test(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new Error(
      `API_BASE_URL must be https (or http on a loopback host); refusing ${url.protocol}//${url.hostname}`,
    )
  }
  return url
}

/** Returns the remote target described by env, or null for local mode. Throws on unsafe or partial config. */
export function resolveRemoteTarget(env: Record<string, string | undefined>): RemoteTarget | null {
  const baseUrl = env.API_BASE_URL?.trim()
  const token = env.API_TEST_TOKEN?.trim()
  if (!baseUrl && !token) return null
  if (!baseUrl || !token) throw new Error('Remote mode needs both API_BASE_URL and API_TEST_TOKEN')
  if (env.API_TEST_ALLOW_REMOTE !== '1') {
    throw new Error('Refusing to run against a remote server: set API_TEST_ALLOW_REMOTE=1 to opt in (never use prod)')
  }
  const url = assertSafeRemoteUrl(baseUrl)
  const otherToken = env.API_TEST_TOKEN_OTHER?.trim()
  return { baseUrl: url.origin + url.pathname.replace(/\/+$/, ''), token, ...(otherToken ? { otherToken } : {}) }
}

/**
 * The remote target from env, or null. Local mode (the app booted in-process) ran on Postgres and was
 * removed with it in the serverless migration's Phase 1; `npm run local` (Phase 4) provides a local server to point it at.
 */
export async function createTarget(env: Record<string, string | undefined> = process.env): Promise<ApiTarget | null> {
  const remote = resolveRemoteTarget(env)
  if (!remote) return null
  return { mode: 'remote', ...remote, stop: async () => {} }
}

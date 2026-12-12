import http2 from 'node:http2'
import { SignJWT, importPKCS8 } from 'jose'
import type { PushSender } from '../../application/ports/PushSender.js'
import type { PushMessage, PushResult, PushTarget } from '../../domain/devices/Push.js'

export type ApnsConfig = {
  /** Apple Developer team id (10 characters). */
  teamId: string
  /** Id of the APNs auth key (.p8). */
  keyId: string
  /** Contents of the .p8 file. Literal `\n` sequences are accepted so it fits on one env line. */
  privateKey: string
}

/** One HTTP/2 POST to APNs. Rejects on any network error or timeout; the sender maps that to `failed`. */
export type ApnsTransport = (req: {
  origin: string
  path: string
  headers: Record<string, string>
  body: string
  timeoutMs: number
}) => Promise<{ status: number; body: string }>

const ORIGINS = {
  development: 'https://api.sandbox.push.apple.com',
  production: 'https://api.push.apple.com',
} as const
const TIMEOUT_MS = 5000
/** Apple rejects provider tokens older than an hour and throttles refreshes more often than every 20 minutes. */
const TOKEN_TTL_MS = 50 * 60 * 1000
/** 400 reasons that mean the token will never work for this app: the caller deletes the device record. */
const DEAD_TOKEN_REASONS = new Set(['BadDeviceToken', 'DeviceTokenNotForTopic'])

export function createApnsSender(
  config: ApnsConfig,
  transport: ApnsTransport = http2Transport,
  now: () => number = Date.now,
): PushSender {
  const pem = config.privateKey.replaceAll('\\n', '\n')
  let cached: { jwt: Promise<string>; issuedAtMs: number } | null = null

  async function sign(issuedAtMs: number): Promise<string> {
    const key = await importPKCS8(pem, 'ES256')
    return new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: config.keyId })
      .setIssuer(config.teamId)
      .setIssuedAt(Math.floor(issuedAtMs / 1000))
      .sign(key)
  }

  /** The provider token, signed at most once per 50 minutes (and once across concurrent sends). */
  function providerToken(): Promise<string> {
    const at = now()
    if (!cached || at - cached.issuedAtMs >= TOKEN_TTL_MS) {
      const entry = { jwt: sign(at), issuedAtMs: at }
      entry.jwt.catch(() => {
        if (cached === entry) cached = null
      })
      cached = entry
    }
    return cached.jwt
  }

  async function deliver(target: PushTarget, topic: string, message: PushMessage): Promise<PushResult> {
    const headers: Record<string, string> = {
      authorization: `bearer ${await providerToken()}`,
      'apns-topic': topic,
      'apns-push-type': 'alert',
      'apns-priority': '10',
    }
    if (message.collapseId !== undefined) headers['apns-collapse-id'] = message.collapseId
    if (message.expiresAt !== undefined) {
      headers['apns-expiration'] = String(Math.floor(message.expiresAt.getTime() / 1000))
    }
    const alert =
      'locKey' in message
        ? { 'title-loc-key': message.titleLocKey, 'loc-key': message.locKey, 'loc-args': message.locArgs }
        : { title: message.title, body: message.body }
    const body = JSON.stringify({
      ...message.data,
      aps: { alert, sound: 'default', ...(message.threadId === undefined ? {} : { 'thread-id': message.threadId }) },
      kind: message.kind,
    })

    const response = await transport({
      origin: ORIGINS[target.environment],
      path: `/3/device/${target.token}`,
      headers,
      body,
      timeoutMs: TIMEOUT_MS,
    })
    if (response.status === 200) return { kind: 'delivered' }

    const reason = parseReason(response.body)
    if (response.status === 410 || (response.status === 400 && DEAD_TOKEN_REASONS.has(reason))) {
      return { kind: 'token_invalid', reason }
    }
    if (response.status === 403 && reason === 'ExpiredProviderToken') cached = null
    return { kind: 'failed', status: response.status, reason }
  }

  return {
    async send(target, message) {
      if (target.topic === null) return { kind: 'failed', status: null, reason: 'no APNs topic for this device' }
      try {
        return await deliver(target, target.topic, message)
      } catch (error) {
        return { kind: 'failed', status: null, reason: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}

/** APNs error bodies are `{ "reason": "..." }`; anything else yields an empty reason. */
function parseReason(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body)
    if (parsed && typeof parsed === 'object' && 'reason' in parsed && typeof parsed.reason === 'string') {
      return parsed.reason
    }
  } catch {
    // Not JSON.
  }
  return ''
}

/** Opens a session per request: sends are rare enough that pooling is not worth its lifecycle on serverless. */
const http2Transport: ApnsTransport = ({ origin, path, headers, body, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const session = http2.connect(origin)
    let settled = false
    const finish = (outcome: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      session.close()
      outcome()
    }
    const timer = setTimeout(() => {
      finish(() => reject(new Error(`APNs request timed out after ${timeoutMs} ms`)))
      session.destroy()
    }, timeoutMs)

    session.on('error', (error) => finish(() => reject(error)))
    const stream = session.request({
      ':method': 'POST',
      ':path': path,
      'content-type': 'application/json',
      ...headers,
    })
    let status = 0
    const chunks: Buffer[] = []
    stream.on('response', (responseHeaders) => {
      status = Number(responseHeaders[':status'])
    })
    stream.on('data', (chunk: Buffer) => chunks.push(chunk))
    stream.on('end', () => finish(() => resolve({ status, body: Buffer.concat(chunks).toString('utf8') })))
    stream.on('error', (error) => finish(() => reject(error)))
    stream.end(body)
  })

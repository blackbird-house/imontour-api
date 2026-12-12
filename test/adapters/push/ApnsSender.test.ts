import { decodeJwt, decodeProtectedHeader, exportPKCS8, generateKeyPair, jwtVerify } from 'jose'
import { describe, expect, it } from 'vitest'
import { createApnsSender, type ApnsTransport } from '../../../src/adapters/push/ApnsSender.js'
import type { PushMessage, PushTarget } from '../../../src/domain/devices/Push.js'

const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true })
const pem = await exportPKCS8(privateKey)
const config = { teamId: 'TEAM123456', keyId: 'KEY1234567', privateKey: pem }

const target: PushTarget = { token: 'abc123token', environment: 'production', topic: 'com.example.imontour' }
const message: PushMessage = { title: 'Hello', body: 'World', kind: 'test' }

type Request = Parameters<ApnsTransport>[0]
type Reply = { status: number; body: string }

/** Records each request and answers with the scripted replies in order (200 once they run out). */
function fakeTransport(...replies: Reply[]) {
  const requests: Request[] = []
  const transport: ApnsTransport = async (req) => {
    requests.push(req)
    return replies[requests.length - 1] ?? { status: 200, body: '' }
  }
  return { requests, transport }
}

const reason = (status: number, r: string): Reply => ({ status, body: JSON.stringify({ reason: r }) })

describe('createApnsSender', () => {
  it('posts to the sandbox host for a development token and the production host otherwise', async () => {
    const { requests, transport } = fakeTransport()
    const sender = createApnsSender(config, transport)
    await sender.send({ ...target, environment: 'development' }, message)
    await sender.send({ ...target, environment: 'production' }, message)
    expect(requests.map((r) => r.origin)).toEqual(['https://api.sandbox.push.apple.com', 'https://api.push.apple.com'])
  })

  it('sends the documented request', async () => {
    const { requests, transport } = fakeTransport()
    const sender = createApnsSender(config, transport)
    await sender.send(target, message)
    const expiresAt = new Date('2026-12-06T10:00:00.500Z')
    await sender.send(target, { ...message, collapseId: 'chat-1', expiresAt })

    const [plain, full] = requests
    expect(plain!.path).toBe('/3/device/abc123token')
    expect(plain!.timeoutMs).toBe(5000)
    expect(plain!.headers).toMatchObject({
      'apns-topic': 'com.example.imontour',
      'apns-push-type': 'alert',
      'apns-priority': '10',
    })
    expect(plain!.headers).not.toHaveProperty('apns-collapse-id')
    expect(plain!.headers).not.toHaveProperty('apns-expiration')
    expect(JSON.parse(plain!.body)).toEqual({
      aps: { alert: { title: 'Hello', body: 'World' }, sound: 'default' },
      kind: 'test',
    })
    expect(full!.headers['apns-collapse-id']).toBe('chat-1')
    expect(full!.headers['apns-expiration']).toBe(String(Math.floor(expiresAt.getTime() / 1000)))
  })

  it('sends a localized alert with its thread and extra keys, as the app reads trip reminders', async () => {
    const { requests, transport } = fakeTransport()
    await createApnsSender(config, transport).send(target, {
      titleLocKey: 'PUSH_TRIP_START_TITLE',
      locKey: 'PUSH_TRIP_START_BODY',
      locArgs: ['3', 'London'],
      kind: 'tripStart',
      threadId: 'trip-1',
      data: { tripId: 'trip-1', destinationId: 'd-1' },
    })
    expect(JSON.parse(requests[0]!.body)).toEqual({
      aps: {
        alert: {
          'title-loc-key': 'PUSH_TRIP_START_TITLE',
          'loc-key': 'PUSH_TRIP_START_BODY',
          'loc-args': ['3', 'London'],
        },
        sound: 'default',
        'thread-id': 'trip-1',
      },
      kind: 'tripStart',
      tripId: 'trip-1',
      destinationId: 'd-1',
    })
  })

  it('signs the provider token with ES256, kid = keyId, iss = teamId, and sends it as "bearer <jwt>"', async () => {
    const { requests, transport } = fakeTransport()
    await createApnsSender(config, transport).send(target, message)
    const authorization = requests[0]!.headers['authorization']!
    expect(authorization).toMatch(/^bearer /)
    const jwt = authorization.slice('bearer '.length)
    expect(decodeProtectedHeader(jwt)).toMatchObject({ alg: 'ES256', kid: config.keyId })
    expect(decodeJwt(jwt)).toMatchObject({ iss: config.teamId })
    expect(typeof decodeJwt(jwt).iat).toBe('number')
    await expect(jwtVerify(jwt, publicKey, { issuer: config.teamId })).resolves.toBeDefined()
  })

  it('accepts a private key with literal \\n sequences', async () => {
    const { transport } = fakeTransport()
    const sender = createApnsSender({ ...config, privateKey: pem.trim().replaceAll('\n', '\\n') }, transport)
    await expect(sender.send(target, message)).resolves.toEqual({ kind: 'delivered' })
  })

  it('reuses the provider token for 50 minutes, then signs a new one', async () => {
    const { requests, transport } = fakeTransport()
    let clock = Date.parse('2026-12-05T10:00:00Z')
    const sender = createApnsSender(config, transport, () => clock)
    const auth = (i: number) => requests[i]!.headers['authorization']

    await sender.send(target, message)
    clock += 49 * 60 * 1000
    await sender.send(target, message)
    expect(auth(1)).toBe(auth(0))

    clock += 2 * 60 * 1000
    await sender.send(target, message)
    expect(auth(2)).not.toBe(auth(0))
    expect(decodeJwt(auth(2)!.slice(7)).iat).toBe(Math.floor(clock / 1000))
  })

  it('200 is delivered', async () => {
    const { transport } = fakeTransport({ status: 200, body: '' })
    await expect(createApnsSender(config, transport).send(target, message)).resolves.toEqual({ kind: 'delivered' })
  })

  it('410 is token_invalid; 400 BadDeviceToken and 400 DeviceTokenNotForTopic are token_invalid', async () => {
    const { transport } = fakeTransport(
      reason(410, 'Unregistered'),
      reason(400, 'BadDeviceToken'),
      reason(400, 'DeviceTokenNotForTopic'),
    )
    const sender = createApnsSender(config, transport)
    expect(await sender.send(target, message)).toEqual({ kind: 'token_invalid', reason: 'Unregistered' })
    expect(await sender.send(target, message)).toEqual({ kind: 'token_invalid', reason: 'BadDeviceToken' })
    expect(await sender.send(target, message)).toEqual({ kind: 'token_invalid', reason: 'DeviceTokenNotForTopic' })
  })

  it('400 PayloadTooLarge, 403 ExpiredProviderToken, 429 and 500 are failed with the status and reason', async () => {
    const { transport } = fakeTransport(
      reason(400, 'PayloadTooLarge'),
      reason(403, 'ExpiredProviderToken'),
      reason(429, 'TooManyRequests'),
      { status: 500, body: 'not json' },
    )
    const sender = createApnsSender(config, transport)
    expect(await sender.send(target, message)).toEqual({ kind: 'failed', status: 400, reason: 'PayloadTooLarge' })
    expect(await sender.send(target, message)).toEqual({ kind: 'failed', status: 403, reason: 'ExpiredProviderToken' })
    expect(await sender.send(target, message)).toEqual({ kind: 'failed', status: 429, reason: 'TooManyRequests' })
    expect(await sender.send(target, message)).toEqual({ kind: 'failed', status: 500, reason: '' })
  })

  it('a 403 ExpiredProviderToken makes the next send sign a fresh token', async () => {
    const { requests, transport } = fakeTransport(reason(403, 'ExpiredProviderToken'))
    let clock = Date.parse('2026-12-05T10:00:00Z')
    const sender = createApnsSender(config, transport, () => clock)
    await sender.send(target, message)
    clock += 1000
    await sender.send(target, message)
    expect(requests[1]!.headers['authorization']).not.toBe(requests[0]!.headers['authorization'])
  })

  it('a transport that throws is failed with status null, not a rejection', async () => {
    const transport: ApnsTransport = async () => {
      throw new Error('connect ECONNREFUSED')
    }
    await expect(createApnsSender(config, transport).send(target, message)).resolves.toEqual({
      kind: 'failed',
      status: null,
      reason: 'connect ECONNREFUSED',
    })
  })

  it('a target with a null topic is failed without calling the transport', async () => {
    const { requests, transport } = fakeTransport()
    const result = await createApnsSender(config, transport).send({ ...target, topic: null }, message)
    expect(result).toMatchObject({ kind: 'failed', status: null })
    expect(requests).toHaveLength(0)
  })
})

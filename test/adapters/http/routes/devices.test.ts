/**
 * Device routes (UsersFunction) through the Lambda handler over in-memory adapters. Ported from the Phase 1 route tests
 * (themselves ported from develop's Postgres route tests, #31): same status codes, bodies and headers.
 */
import { randomUUID } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_BODY_BYTES } from '../../../../src/adapters/http/body.js'
import type { PushConfig } from '../../../../src/adapters/http/routes/devices.js'
import { FixedClock } from '../../../helpers/fakePorts.js'
import {
  createMemoryHandlers,
  TEST_PUSH_TOPIC,
  TEST_PUSH_TOPIC_STAGING,
  type TestResponse,
} from '../../../helpers/memoryHandlers.js'

type Json = Record<string, unknown>

let t = createMemoryHandlers()

beforeEach(() => {
  t = createMemoryHandlers()
})

const body = async (res: TestResponse) => res.json<Json>()

async function expectError(
  res: TestResponse,
  status: number,
  code: string,
): Promise<{ code: string; message: string }> {
  expect(res.status).toBe(status)
  const b = await body(res)
  expect(b.error).toMatchObject({ code })
  return b.error as { code: string; message: string }
}

const validBody = (over: Json = {}): Json => ({
  bundleId: TEST_PUSH_TOPIC,
  apnsToken: 'a1b2c3d4',
  apnsEnvironment: 'development',
  platform: 'ios',
  appVersion: '0.7.0',
  locale: 'en-GB',
  timeZone: 'Europe/London',
  lastActiveAt: '2026-12-01T09:30:00Z',
  preferences: {
    tripReminders: true,
    tripStartLeadDays: 3,
    announcements: false,
    localReminderTripId: null,
    localRemindersSyncedAt: null,
  },
  ...over,
})

const put = (installId: string, subject: string, json: unknown) =>
  t.call(`/v1/me/devices/${installId}`, { method: 'PUT', as: subject, json })
const del = (installId: string, subject: string) =>
  t.call(`/v1/me/devices/${installId}`, { method: 'DELETE', as: subject })
const rowCount = async (installId: string) => (t.devices.byInstall.has(installId) ? 1 : 0)

describe('PUT /v1/me/devices/{installId}', () => {
  it('creates the device and returns 200 with the record plus createdAt and updatedAt', async () => {
    const subject = randomUUID()
    const installId = randomUUID()
    const res = await put(installId, subject, validBody())
    expect(res.status).toBe(200)
    expect(res.header('content-type')).toBe('application/json')
    expect(await body(res)).toEqual({
      ...validBody(),
      lastActiveAt: '2026-12-01T09:30:00.000Z',
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      updatedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
    })
    // The bundle id the device registered with is its topic.
    const userId = await t.userIdFor(subject)
    expect(await t.devices.getPushTarget(userId, installId)).toEqual({
      token: 'a1b2c3d4',
      environment: 'development',
      topic: TEST_PUSH_TOPIC,
    })
  })

  it('is idempotent and updates fields on the same installId', async () => {
    const subject = randomUUID()
    const installId = randomUUID()
    const first = await body(await put(installId, subject, validBody()))
    const again = await body(await put(installId, subject, validBody()))
    expect(again).toEqual({ ...first, updatedAt: expect.any(String) })
    const changed = await put(installId, subject, validBody({ apnsToken: 'ff00', appVersion: '0.8.0' }))
    expect(changed.status).toBe(200)
    expect(await body(changed)).toMatchObject({ apnsToken: 'ff00', appVersion: '0.8.0', createdAt: first.createdAt })
    expect(await rowCount(installId)).toBe(1)
  })

  it("moves the device to another user, and the previous owner's DELETE leaves it in place", async () => {
    const first = randomUUID()
    const second = randomUUID()
    const installId = randomUUID()
    expect((await put(installId, first, validBody())).status).toBe(200)
    expect((await put(installId, second, validBody({ apnsToken: 'beef' }))).status).toBe(200)
    expect(await t.devices.getPushTarget(await t.userIdFor(first), installId)).toBeNull()

    expect((await del(installId, first)).status).toBe(204)
    expect(await rowCount(installId)).toBe(1)
    expect(await t.devices.getPushTarget(await t.userIdFor(second), installId)).toMatchObject({ token: 'beef' })
  })

  it('keeps unknown preference keys', async () => {
    const preferences = { tripReminders: false, someFutureSetting: 'x', another: 7, nothing: null }
    const res = await put(randomUUID(), randomUUID(), validBody({ preferences }))
    expect(res.status).toBe(200)
    expect((await body(res)).preferences).toEqual(preferences)
  })

  it('accepts a lead time of 0 (off) and a 200 character token', async () => {
    const res = await put(
      randomUUID(),
      randomUUID(),
      validBody({ apnsToken: 'ab'.repeat(100), preferences: { tripStartLeadDays: 0 } }),
    )
    expect(res.status).toBe(200)
  })

  it.each([
    ['a non-hex apnsToken', { apnsToken: 'abcg' }, 'apnsToken'],
    ['a 201 character apnsToken', { apnsToken: 'a'.repeat(201) }, 'apnsToken'],
    ['an empty apnsToken', { apnsToken: '' }, 'apnsToken'],
    ['a malformed bundleId', { bundleId: 'not a bundle id' }, 'bundleId'],
    ['a bundleId this server does not send for', { bundleId: 'com.other.app' }, 'bundleId'],
    ['an unknown apnsEnvironment', { apnsEnvironment: 'sandbox' }, 'apnsEnvironment'],
    ['an unknown platform', { platform: 'android' }, 'platform'],
    ['a non-string appVersion', { appVersion: 7 }, 'appVersion'],
    ['a malformed locale', { locale: 'not a locale' }, 'locale'],
    ['an unknown time zone', { timeZone: 'Mars/Base' }, 'timeZone'],
    ['a UTC offset as time zone', { timeZone: '+01:00' }, 'timeZone'],
    ['a compact UTC offset as time zone', { timeZone: '-0530' }, 'timeZone'],
    ['an empty appVersion', { appVersion: '' }, 'appVersion'],
    ['a non-ISO lastActiveAt', { lastActiveAt: 'yesterday' }, 'lastActiveAt'],
    ['a lead time of 2', { preferences: { tripStartLeadDays: 2 } }, 'preferences.tripStartLeadDays'],
    ['a string lead time', { preferences: { tripStartLeadDays: '3' } }, 'preferences.tripStartLeadDays'],
    ['a nested object in preferences', { preferences: { nested: {} } }, 'preferences.nested'],
    ['a float in preferences', { preferences: { ratio: 1.5 } }, 'preferences.ratio'],
    ['preferences that is not an object', { preferences: [] }, 'preferences'],
  ])('rejects %s with 422 naming the field', async (_label, over, path) => {
    const error = await expectError(await put(randomUUID(), randomUUID(), validBody(over)), 422, 'unprocessable')
    expect(error.message.startsWith(`${path}:`)).toBe(true)
  })

  it('rejects a missing field with 422', async () => {
    const rest = validBody()
    delete rest.timeZone
    const error = await expectError(await put(randomUUID(), randomUUID(), rest), 422, 'unprocessable')
    expect(error.message.startsWith('timeZone:')).toBe(true)
  })

  it('treats a non-UUID installId like any missing resource: 404', async () => {
    await expectError(await put('not-a-uuid', randomUUID(), validBody()), 404, 'not_found')
    await expectError(await del('not-a-uuid', randomUUID()), 404, 'not_found')
  })

  it('is 400 for malformed JSON, 415 for another content type, 413 above 1 MB, 401 without a token', async () => {
    const as = randomUUID()
    const path = `/v1/me/devices/${randomUUID()}`
    const send = (headers: Record<string, string>, bodyText: string) =>
      t.call(path, { method: 'PUT', as, headers, body: bodyText })
    await expectError(await send({ 'Content-Type': 'application/json' }, '{'), 400, 'bad_request')
    await expectError(await send({ 'Content-Type': 'text/plain' }, '{}'), 415, 'unsupported_media_type')
    await expectError(
      await send({ 'Content-Type': 'application/json' }, JSON.stringify({ appVersion: 'x'.repeat(MAX_BODY_BYTES) })),
      413,
      'payload_too_large',
    )
    await expectError(await t.call(path, { method: 'PUT', json: validBody() }), 401, 'unauthorized')
  })
})

describe('DELETE /v1/me/devices/{installId}', () => {
  it('answers 204 for an existing, a missing and a repeated delete, and removes the record', async () => {
    const subject = randomUUID()
    const installId = randomUUID()
    await put(installId, subject, validBody())
    const first = await del(installId, subject)
    expect(first.status).toBe(204)
    expect(first.body).toBeUndefined()
    expect(await rowCount(installId)).toBe(0)
    expect((await del(installId, subject)).status).toBe(204)
    expect((await del(randomUUID(), subject)).status).toBe(204)
  })

  it("answers 204 for someone else's device without removing it", async () => {
    const owner = randomUUID()
    const installId = randomUUID()
    await put(installId, owner, validBody())
    expect((await del(installId, randomUUID())).status).toBe(204)
    expect(await rowCount(installId)).toBe(1)
  })

  it('is 401 without a token', async () => {
    await expectError(await t.call(`/v1/me/devices/${randomUUID()}`, { method: 'DELETE' }), 401, 'unauthorized')
  })
})

describe('DELETE /v1/me', () => {
  it("removes the account's devices and leaves other users' alone", async () => {
    const subject = randomUUID()
    const bystander = randomUUID()
    const mine = [randomUUID(), randomUUID()]
    const theirs = randomUUID()
    for (const id of mine) await put(id, subject, validBody())
    await put(theirs, bystander, validBody())

    expect((await t.call('/v1/me', { method: 'DELETE', as: subject })).status).toBe(204)
    for (const id of mine) expect(await rowCount(id)).toBe(0)
    expect(await rowCount(theirs)).toBe(1)
  })
})

describe('POST /v1/me/devices/{installId}/test', () => {
  beforeEach(() => {
    t.sent.length = 0
    t.pushState.result = { kind: 'delivered' }
  })

  const testPush = (installId: string, subject: string) =>
    t.call(`/v1/me/devices/${installId}/test`, { method: 'POST', as: subject })

  /** Registers a device on handlers with this push wiring, then asks for a test push to it. */
  async function withPush(push: Partial<PushConfig>, installId: string, subject: string) {
    const other = createMemoryHandlers({ push })
    await other.call(`/v1/me/devices/${installId}`, { method: 'PUT', as: subject, json: validBody() })
    const res = await other.call(`/v1/me/devices/${installId}/test`, { method: 'POST', as: subject })
    return { res, sent: other.sent }
  }

  it("sends a literal-text push to the caller's own device and answers 200", async () => {
    const subject = randomUUID()
    const installId = randomUUID()
    await put(installId, subject, validBody({ apnsToken: 'c0ffee', apnsEnvironment: 'production' }))

    const res = await testPush(installId, subject)
    expect(res.status).toBe(200)
    expect(await body(res)).toEqual({ delivered: true })
    expect(t.sent).toHaveLength(1)
    expect(t.sent[0]!.target).toEqual({ token: 'c0ffee', environment: 'production', topic: TEST_PUSH_TOPIC })
    expect(t.sent[0]!.message).toMatchObject({ title: 'Imontour', body: 'Test notification', kind: 'test' })
    // Literal text only: no ids, no trip content.
    expect(Object.keys(t.sent[0]!.message).sort()).toEqual(['body', 'expiresAt', 'kind', 'title'])
  })

  it("is 404 for someone else's installId and for a missing one, and sends nothing", async () => {
    const owner = randomUUID()
    const installId = randomUUID()
    await put(installId, owner, validBody())
    await expectError(await testPush(installId, randomUUID()), 404, 'not_found')
    await expectError(await testPush(randomUUID(), owner), 404, 'not_found')
    expect(t.sent).toHaveLength(0)
  })

  it('is 404 when the route is disabled, even with no sender configured', async () => {
    const subject = randomUUID()
    const installId = randomUUID()
    await put(installId, subject, validBody())
    const { res } = await withPush({ sender: null, topics: null, testRouteEnabled: false }, installId, subject)
    await expectError(res, 404, 'not_found')
    const withSender = await withPush({ testRouteEnabled: false }, installId, subject)
    await expectError(withSender.res, 404, 'not_found')
    expect(withSender.sent).toHaveLength(0)
  })

  it('is 503 when no sender is configured', async () => {
    const subject = randomUUID()
    const installId = randomUUID()
    await put(installId, subject, validBody())
    const { res } = await withPush({ sender: null, topics: null, testRouteEnabled: true }, installId, subject)
    await expectError(res, 503, 'push_unavailable')
  })

  it('a token_invalid result removes the record and answers 409', async () => {
    const subject = randomUUID()
    const installId = randomUUID()
    await put(installId, subject, validBody())
    t.pushState.result = { kind: 'token_invalid', reason: 'BadDeviceToken' }
    await expectError(await testPush(installId, subject), 409, 'conflict')
    expect(await rowCount(installId)).toBe(0)
  })

  it('a failed result answers 502 and keeps the record', async () => {
    const subject = randomUUID()
    const installId = randomUUID()
    await put(installId, subject, validBody())
    t.pushState.result = { kind: 'failed', status: 403, reason: 'ExpiredProviderToken' }
    const error = await expectError(await testPush(installId, subject), 502, 'bad_gateway')
    expect(error.message).toContain('ExpiredProviderToken')
    expect(await rowCount(installId)).toBe(1)
  })

  it('a sender that throws answers 502, not 500, and logs it with the request id', async () => {
    const subject = randomUUID()
    const installId = randomUUID()
    await put(installId, subject, validBody())
    t.pushState.result = 'throw'
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await t.call(`/v1/me/devices/${installId}/test`, { method: 'POST', as: subject, requestId: 'r-9' })
      await expectError(res, 502, 'bad_gateway')
      expect(spy).toHaveBeenCalledWith('test push failed (request r-9)', expect.any(Error))
    } finally {
      spy.mockRestore()
    }
  })

  it('sets the expiry an hour after now, from the clock', async () => {
    const clock = new FixedClock(new Date('2026-12-11T09:00:00.000Z'))
    const timed = createMemoryHandlers({ clock })
    const subject = randomUUID()
    const installId = randomUUID()
    await timed.call(`/v1/me/devices/${installId}`, { method: 'PUT', as: subject, json: validBody() })
    expect((await timed.call(`/v1/me/devices/${installId}/test`, { method: 'POST', as: subject })).status).toBe(200)
    expect(timed.sent[0]!.message.expiresAt).toEqual(new Date('2026-12-11T10:00:00.000Z'))
  })

  it('is 404 for a non-UUID installId and 401 without a token', async () => {
    await expectError(await testPush('not-a-uuid', randomUUID()), 404, 'not_found')
    await expectError(await t.call(`/v1/me/devices/${randomUUID()}/test`, { method: 'POST' }), 401, 'unauthorized')
  })
})

describe('bundleId', () => {
  it("keeps each device's own bundle id, so a Staging token is sent with the Staging topic", async () => {
    const subject = randomUUID()
    const dev = randomUUID()
    const staging = randomUUID()
    expect((await put(dev, subject, validBody({ bundleId: TEST_PUSH_TOPIC }))).status).toBe(200)
    const res = await put(staging, subject, validBody({ bundleId: TEST_PUSH_TOPIC_STAGING, apnsToken: 'beef' }))
    expect(res.status).toBe(200)
    expect((await body(res)).bundleId).toBe(TEST_PUSH_TOPIC_STAGING)

    t.sent.length = 0
    for (const id of [dev, staging]) {
      expect((await t.call(`/v1/me/devices/${id}/test`, { method: 'POST', as: subject })).status).toBe(200)
    }
    expect(t.sent.map((s) => s.target.topic)).toEqual([TEST_PUSH_TOPIC, TEST_PUSH_TOPIC_STAGING])
  })

  it('accepts any well-formed bundle id when the server has no push config', async () => {
    const unconfigured = createMemoryHandlers({ push: { sender: null, topics: null, testRouteEnabled: true } })
    const res = await unconfigured.call(`/v1/me/devices/${randomUUID()}`, {
      method: 'PUT',
      as: randomUUID(),
      json: validBody({ bundleId: 'com.anything.else' }),
    })
    expect(res.status).toBe(200)
  })

  it('requires a bundleId', async () => {
    const rest = validBody()
    delete rest.bundleId
    const error = await expectError(await put(randomUUID(), randomUUID(), rest), 422, 'unprocessable')
    expect(error.message.startsWith('bundleId:')).toBe(true)
  })
})

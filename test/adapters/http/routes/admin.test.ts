/**
 * POST /v1/admin/export (AdminFunction) through the Lambda handler. Ported from the Phase 1 route tests; the
 * export itself (DynamoUserExportReader) has its own adapter tests.
 */
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UserExport } from '../../../../src/application/admin/UserExportReader.js'
import { buildOpenApiDocument } from '../../../../src/openapi.js'
import { FixedClock } from '../../../helpers/fakePorts.js'
import { createMemoryHandlers, TEST_ADMIN_KEY, type RequestInit } from '../../../helpers/memoryHandlers.js'

afterEach(() => vi.restoreAllMocks())

function exportOf(id: string, email: string): UserExport {
  const at = '2026-12-01T09:00:00.000Z'
  return {
    user: { id, displayName: 'Ana', email, locale: null, createdAt: at, updatedAt: at },
    identities: [{ issuer: 'test', subject: 'abc' }],
    trips: [
      {
        id: randomUUID(),
        name: 'Japan',
        schemaVersion: 1,
        revision: 1,
        destinations: [],
        createdAt: at,
        updatedAt: at,
      },
    ],
    devices: [],
  }
}

function setup(adminApiKey?: string | null) {
  const email = `${randomUUID()}@Example.com`
  const id = randomUUID()
  const exported = exportOf(id, email)
  const t = createMemoryHandlers({
    adminApiKey,
    clock: new FixedClock(new Date('2026-12-11T09:00:00.000Z')),
    exports: new Map([[email.toLowerCase(), [exported]]]),
  })
  const asAdmin = (body: unknown, key: string | null = TEST_ADMIN_KEY, init: RequestInit = {}) =>
    t.call('/v1/admin/export', {
      method: 'POST',
      headers: key === null ? {} : { Authorization: `Bearer ${key}` },
      json: { email: body },
      ...init,
    })
  return { t, email, id, exported, asAdmin }
}

describe('POST /v1/admin/export', () => {
  it('returns the export for the email, with no-store and an attachment name', async () => {
    const { email, exported, asAdmin } = setup()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const res = await asAdmin(email.toLowerCase())
    expect(res.status).toBe(200)
    expect(res.header('cache-control')).toBe('no-store')
    expect(res.header('content-disposition')).toBe('attachment; filename="imontour-export-2026-12-11.json"')
    expect(res.json()).toEqual({ exportedAt: '2026-12-11T09:00:00.000Z', users: [exported] })
  })

  it('is 404 for an address we hold nothing for', async () => {
    const { asAdmin } = setup()
    const res = await asAdmin(`${randomUUID()}@example.com`)
    expect(res.status).toBe(404)
    expect(res.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } })
  })

  it('rejects a missing, wrong, non-Bearer or user token with 401, before touching the body', async () => {
    const { asAdmin } = setup()
    const tooBig = { body: 'x'.repeat(5000), headers: {} }
    expect((await asAdmin('a@b.co', null)).status).toBe(401)
    expect((await asAdmin('a@b.co', 'wrong')).status).toBe(401)
    expect((await asAdmin('a@b.co', 'eyJ.user.token')).status).toBe(401)
    const basic = await asAdmin('a@b.co', null, { headers: { Authorization: `Basic ${TEST_ADMIN_KEY}` } })
    expect(basic.status).toBe(401)
    const oversized = await asAdmin('a@b.co', null, tooBig)
    expect(oversized.status).toBe(401)
    expect(oversized.json()).toEqual({ error: { code: 'unauthorized', message: 'Invalid or missing token' } })
  })

  it('is 422 for a missing or malformed email or body, and 413 for a body over 4 KB', async () => {
    const { asAdmin } = setup()
    const unprocessable = { error: { code: 'unprocessable', message: 'body: expected {"email": "..."}' } }
    expect((await asAdmin(undefined)).json()).toEqual(unprocessable)
    expect((await asAdmin('ab')).status).toBe(422)
    const notJson = await asAdmin(null, TEST_ADMIN_KEY, { json: undefined, body: '{nope' })
    expect(notJson.status).toBe(422)
    const tooBig = await asAdmin('x'.repeat(5000))
    expect(tooBig.status).toBe(413)
    expect(tooBig.json()).toEqual({ error: { code: 'payload_too_large', message: 'Payload too large' } })
  })

  it('reads the JSON whatever the content type, as the Phase 1 route did', async () => {
    const { email, asAdmin } = setup()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const res = await asAdmin(null, TEST_ADMIN_KEY, {
      json: undefined,
      body: JSON.stringify({ email }),
      headers: { Authorization: `Bearer ${TEST_ADMIN_KEY}`, 'Content-Type': 'text/plain' },
    })
    expect(res.status).toBe(200)
  })

  it('logs the user ids and the request id, never the email', async () => {
    const { email, id, asAdmin } = setup()
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    await asAdmin(email, TEST_ADMIN_KEY, { requestId: 'r-42' })
    expect(info).toHaveBeenCalledExactlyOnceWith(`admin export: users ${id} (request r-42)`)
    expect(String(info.mock.calls[0]?.[0])).not.toContain(email)
  })

  it('does not exist when no admin API key is configured', async () => {
    const { asAdmin } = setup(null)
    const res = await asAdmin('a@b.co')
    expect(res.status).toBe(404)
    expect(res.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } })
  })

  it('is not in the OpenAPI document', () => {
    expect(Object.keys((buildOpenApiDocument() as { paths: object }).paths)).not.toContain('/v1/admin/export')
  })
})

describe('POST /v1/admin/announcements', () => {
  const body = { title: { en: 'News' }, body: { en: 'Something new' }, dryRun: false }

  function announce(json: unknown, options: { key?: string | null; adminApiKey?: string | null } = {}) {
    const t = createMemoryHandlers({
      adminApiKey: options.adminApiKey,
      clock: new FixedClock(new Date('2026-12-11T09:00:00.000Z')),
    })
    const send = (
      next: unknown = json,
      key: string | null = options.key === undefined ? TEST_ADMIN_KEY : options.key,
    ) =>
      t.call('/v1/admin/announcements', {
        method: 'POST',
        headers: key === null ? {} : { Authorization: `Bearer ${key}` },
        json: next,
      })
    return { t, send }
  }

  it('accepts an announcement with 202 and answers 429 with Retry-After to the next one', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    const { send } = announce(body)
    const first = await send()
    expect(first.status).toBe(202)
    expect(first.json()).toEqual({ devices: 0, id: expect.any(String), sendAt: '2026-12-11T09:00:00.000Z' })
    const second = await send()
    expect(second.status).toBe(429)
    expect(second.header('retry-after')).toBe('86400')
    expect(second.json()).toEqual({
      error: { code: 'rate_limited', message: 'One announcement is allowed every 24 hours' },
    })
  })

  it('answers a dry run with the device count and stores nothing', async () => {
    const { t, send } = announce({ ...body, dryRun: true })
    const res = await send()
    expect(res.status).toBe(200)
    expect(res.json()).toEqual({ dryRun: true, devices: 0 })
    expect(t.announcements.all()).toEqual([])
  })

  it('is 401 without the key and 404 when no key is configured', async () => {
    expect((await announce(body, { key: null }).send()).status).toBe(401)
    expect((await announce(body, { key: 'wrong' }).send()).status).toBe(401)
    expect((await announce(body, { adminApiKey: null }).send()).status).toBe(404)
  })

  it.each([
    ['no English title', { title: { pt: 'Novidades' }, body: { en: 'x' } }],
    ['no body', { title: { en: 'x' }, dryRun: false }],
    ['no dryRun, which must never default to sending', { title: { en: 'x' }, body: { en: 'x' } }],
    ['an empty text', { title: { en: ' ' }, body: { en: 'x' } }],
    ['a title over 100 characters', { title: { en: 'x'.repeat(101) }, body: { en: 'x' } }],
    ['a body over 500 characters', { title: { en: 'x' }, body: { en: 'x'.repeat(501) } }],
    ['a locale key that is not a tag', { title: { en: 'x', 'not a tag': 'y' }, body: { en: 'x' } }],
    ['a misspelt filter', { ...body, platform: ['ios'] }],
    ['an empty platform list', { ...body, platforms: [] }],
    ['an unknown platform', { ...body, platforms: ['android'] }],
    ['a version that is not numbers', { ...body, minAppVersion: 'latest' }],
    ['a send time that is not a time', { ...body, sendAt: 'tomorrow' }],
    ['a send time over 30 days ahead', { ...body, sendAt: '2027-02-01T00:00:00Z' }],
  ])('is 422 for %s', async (_name, json) => {
    const res = await announce(json).send()
    expect(res.status).toBe(422)
    expect(res.json()).toMatchObject({ error: { code: 'unprocessable' } })
  })

  it('is 413 for a body over 8 KB', async () => {
    const res = await announce({ ...body, pad: 'x'.repeat(9000) }).send()
    expect(res.status).toBe(413)
  })

  it('logs the id and the count, never the words', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const res = await announce(body).send()
    expect(info).toHaveBeenCalledExactlyOnceWith(
      `admin announcement ${res.json().id}: 0 device(s), send at 2026-12-11T09:00:00.000Z (request req-test)`,
    )
  })

  it('is not in the OpenAPI document', () => {
    expect(Object.keys((buildOpenApiDocument() as { paths: object }).paths)).not.toContain('/v1/admin/announcements')
  })
})

/**
 * POST /v1/admin/export (AdminFunction) through the Lambda handler. Ported from the Phase 1 Hono route tests; the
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

  it('reads the JSON whatever the content type, as the Hono route did', async () => {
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

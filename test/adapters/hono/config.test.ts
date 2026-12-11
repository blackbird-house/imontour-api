import { describe, expect, it } from 'vitest'
import { configRoute } from '../../../src/adapters/hono/routes/config.js'

const app = configRoute({ get: async () => ({ body: { a: 1 }, version: 'abc123' }) })

describe('GET /config', () => {
  it('sends the version as a strong ETag', async () => {
    const res = await app.request('/config')
    expect(res.status).toBe(200)
    expect(res.headers.get('ETag')).toBe('"abc123"')
    expect(res.headers.get('Cache-Control')).toBe('no-cache')
    expect(await res.json()).toEqual({ a: 1 })
  })

  it.each(['"abc123"', 'W/"abc123"', '*', '"zzz", "abc123"'])('answers If-None-Match %s with 304', async (value) => {
    const res = await app.request('/config', { headers: { 'If-None-Match': value } })
    expect(res.status).toBe(304)
    expect(res.headers.get('ETag')).toBe('"abc123"')
  })

  it('answers another ETag with 200', async () => {
    expect((await app.request('/config', { headers: { 'If-None-Match': '"other"' } })).status).toBe(200)
  })
})

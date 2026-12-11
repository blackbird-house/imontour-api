import { describe, expect, it } from 'vitest'
import { MAX_BODY_BYTES } from '../../../src/adapters/hono/App.js'
import { createMemoryApp } from '../../helpers/memoryApp.js'

describe('app-wide handlers', () => {
  it('answers an unknown route with the JSON 404 error', async () => {
    const res = await createMemoryApp().request('/v1/nope')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: { code: 'not_found', message: 'Not found' } })
  })

  it('answers a body above 1 MB with 413 payload_too_large, not 500', async () => {
    const res = await createMemoryApp().request('/v1/me', {
      method: 'PATCH',
      as: 'someone',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'x'.repeat(MAX_BODY_BYTES) }),
    })
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ error: { code: 'payload_too_large' } })
  })
})

/** Trip routes through the Hono app over in-memory use cases: the HTTP mapping of the trip rules. */
import { describe, expect, it } from 'vitest'
import { createMemoryApp } from '../../helpers/memoryApp.js'

const body = { schemaVersion: 1, name: 'Trip', destinations: [] }

async function created(request: ReturnType<typeof createMemoryApp>['request']) {
  const res = await request('/v1/trips', { as: 'abc', method: 'POST', json: body })
  expect(res.status).toBe(201)
  return (await res.json()) as { id: string; revision: number }
}

describe('trip routes', () => {
  it('answers a replace without If-Match with 428 and the same body as before', async () => {
    const { request } = createMemoryApp()
    const trip = await created(request)
    const res = await request(`/v1/trips/${trip.id}`, { as: 'abc', method: 'PUT', json: body })
    expect(res.status).toBe(428)
    expect(await res.json()).toEqual({
      error: { code: 'precondition_required', message: 'If-Match header is required' },
    })
  })

  it('answers a stale If-Match with 412 and the current revision', async () => {
    const { request } = createMemoryApp()
    const trip = await created(request)
    await request(`/v1/trips/${trip.id}`, { as: 'abc', method: 'PATCH', json: { name: 'r2' } })
    const res = await request(`/v1/trips/${trip.id}`, {
      as: 'abc',
      method: 'PUT',
      json: body,
      headers: { 'If-Match': '"1"' },
    })
    expect(res.status).toBe(412)
    expect(await res.json()).toEqual({
      error: { code: 'precondition_failed', message: 'Precondition failed' },
      currentRevision: 2,
    })
  })

  it('replaces with the current If-Match and returns the new ETag', async () => {
    const { request } = createMemoryApp()
    const trip = await created(request)
    const res = await request(`/v1/trips/${trip.id}`, {
      as: 'abc',
      method: 'PUT',
      json: { ...body, name: 'New' },
      headers: { 'If-Match': '"1"' },
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('ETag')).toBe('"2"')
    expect(await res.json()).toMatchObject({ name: 'New', revision: 2 })
  })

  it('answers a cursor the store did not issue with 400 naming the cursor', async () => {
    const { request } = createMemoryApp()
    const res = await request('/v1/trips?cursor=nope', { as: 'abc' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: { code: 'bad_request', message: 'cursor: invalid cursor' } })
  })

  it('lists summaries, not documents', async () => {
    const { request } = createMemoryApp()
    await created(request)
    const res = await request('/v1/trips', { as: 'abc' })
    expect(res.status).toBe(200)
    const list = (await res.json()) as { items: Record<string, unknown>[]; nextCursor: string | null }
    expect(list.nextCursor).toBeNull()
    expect(list.items[0]).toMatchObject({ name: 'Trip', destinationCount: 0, placeNames: [] })
    expect(list.items[0]).not.toHaveProperty('destinations')
  })
})

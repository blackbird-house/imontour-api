import { describe, expect, it } from 'vitest'
import remoteConfig from '../../../config/remote-config.json' with { type: 'json' }
import { StaticRemoteConfigSource } from '../../../src/adapters/config/StaticRemoteConfigSource.js'

describe('StaticRemoteConfigSource', () => {
  it('serves the document as given, with a 16 hex digit version', async () => {
    const doc = { schemaVersion: 1, flags: {} }
    const { body, version } = await new StaticRemoteConfigSource(doc).get()
    expect(body).toBe(doc)
    expect(version).toMatch(/^[0-9a-f]{16}$/)
  })

  it('gives equal documents the same version and different ones a different version', async () => {
    const a = (await new StaticRemoteConfigSource({ flags: { x: 1 } }).get()).version
    const b = (await new StaticRemoteConfigSource({ flags: { x: 1 } }).get()).version
    const c = (await new StaticRemoteConfigSource({ flags: { x: 2 } }).get()).version
    expect(a).toBe(b)
    expect(c).not.toBe(a)
  })

  it('takes the bundled config/remote-config.json', async () => {
    expect((await new StaticRemoteConfigSource(remoteConfig).get()).body).toEqual(remoteConfig)
  })
})

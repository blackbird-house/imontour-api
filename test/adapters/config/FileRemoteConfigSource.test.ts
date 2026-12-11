import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FileRemoteConfigSource } from '../../../src/adapters/config/FileRemoteConfigSource.js'

describe('FileRemoteConfigSource', () => {
  it('returns the parsed document and a version that follows its bytes', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'config-')), 'config.json')
    writeFileSync(file, '{"a":1}')
    const source = new FileRemoteConfigSource(file)

    const first = await source.get()
    expect(first.body).toEqual({ a: 1 })
    expect(first.version).toMatch(/^[0-9a-f]{16}$/)
    expect((await source.get()).version).toBe(first.version)

    writeFileSync(file, '{"a":2}')
    expect((await source.get()).version).not.toBe(first.version)
  })
})

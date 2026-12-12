/**
 * release-please bumps `package.json` in its release PR, and CI does not run on that PR.
 * `openapi.yaml` carries the same version, so release-please must update it too, or
 * `openapi:check` fails on the release and nothing deploys.
 */

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildOpenApiDocument, formatOpenApiDocument } from '../../src/openapi.js'

const committed = readFileSync('openapi.yaml', 'utf8')
const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }

/** What release-please's `generic` updater does: replace the version on annotated lines. */
const bump = (file: string, next: string): string =>
  file.replace(/^.*x-release-please-version.*$/gm, (line) => line.replace(/\d+\.\d+\.\d+/, next))

describe('a release', () => {
  it('has release-please update openapi.yaml', () => {
    const config = JSON.parse(readFileSync('release-please-config.json', 'utf8')) as {
      packages: Record<string, { 'extra-files'?: unknown[] }>
    }
    expect(config.packages['.']?.['extra-files']).toContainEqual({ type: 'generic', path: 'openapi.yaml' })
  })

  it('leaves openapi.yaml exactly as the generator writes it for the new version', () => {
    const released = formatOpenApiDocument(buildOpenApiDocument()).replace(`version: ${version} `, 'version: 9.8.7 ')
    expect(released).toContain('version: 9.8.7 # x-release-please-version')
    expect(bump(committed, '9.8.7')).toBe(released)
  })
})

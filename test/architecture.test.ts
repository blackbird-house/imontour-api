/**
 * The layering rules of docs/architecture/layering.md, checked over every import in `src/` (static imports,
 * `export ... from` and dynamic `import()`). The checker is tested on synthetic import lists so it is known to fail.
 */
import { describe, expect, it } from 'vitest'
import { checkImports, formatViolation, readImports, type ImportRef } from './helpers/importRules.js'

const imp = (from: string, specifier: string): ImportRef => ({ from, specifier })

describe('architecture: src/ follows the layering rules', () => {
  it('has no import that breaks a rule', () => {
    const imports = readImports('src')
    expect(imports.length).toBeGreaterThan(100) // the reader found the code
    expect(checkImports(imports).map(formatViolation)).toEqual([])
  })
})

describe('architecture checker (synthetic imports)', () => {
  const rules = (imports: ImportRef[]) => checkImports(imports).map((v) => v.rule)

  it('accepts imports the layers allow', () => {
    expect(
      checkImports([
        imp('domain/trips/Trip.ts', './errors.js'),
        imp('domain/trips/Trip.ts', '../shared/errors.js'),
        imp('application/trips/TripUseCases.ts', '../../domain/trips/Trip.js'),
        imp('application/users/UserUseCases.ts', '../ports/Clock.js'),
        imp('adapters/dynamo/DynamoTripRepository.ts', '../../application/trips/TripRepository.js'),
        imp('adapters/dynamo/client.ts', '@aws-sdk/client-dynamodb'),
        imp('adapters/http/contract/trip.ts', '../../../domain/trips/Trip.js'),
        imp('adapters/http/contract/trip.ts', 'zod'),
        imp('handlers/container.ts', '../adapters/http/handler.js'),
        imp('handlers/container.ts', '@aws-sdk/client-ssm'),
      ]),
    ).toEqual([])
  })

  it('rejects domain importing outside domain, a package or a Node built-in', () => {
    const found = checkImports([
      imp('domain/trips/Trip.ts', '../../application/ports/Clock.js'),
      imp('domain/trips/Trip.ts', 'zod'),
      imp('domain/users/User.ts', 'node:crypto'),
      imp('domain/users/User.ts', '../../adapters/system/randomIds.js'),
    ])
    expect(found).toHaveLength(4)
    expect(found.every((v) => v.rule === 'domain may import only domain')).toBe(true)
  })

  it('rejects application importing adapters, handlers or a framework', () => {
    const found = checkImports([
      imp('application/trips/TripUseCases.ts', '../../adapters/dynamo/client.js'),
      imp('application/trips/TripUseCases.ts', '../../handlers/container.js'),
      imp('application/users/UserUseCases.ts', '@aws-sdk/client-dynamodb'),
      imp('application/users/UserUseCases.ts', '@aws-sdk/lib-dynamodb'),
      imp('application/users/UserUseCases.ts', 'jose'),
      imp('application/users/UserUseCases.ts', 'zod'),
      imp('application/users/UserUseCases.ts', 'hono'),
      imp('application/users/UserUseCases.ts', 'hono/cors'),
      imp('application/users/UserUseCases.ts', '@hono/zod-openapi'),
      imp('application/users/UserUseCases.ts', '@asteasolutions/zod-to-openapi'),
    ])
    expect(new Set(found.map((v) => v.specifier)).size).toBe(10) // every import is named
  })

  it('does not mistake a similarly named package for a framework', () => {
    expect(checkImports([imp('application/a.ts', 'joseph'), imp('application/a.ts', 'zodiac')])).toEqual([])
  })

  it('rejects adapters importing handlers', () => {
    expect(rules([imp('adapters/http/routes/trips.ts', '../../../handlers/container.js')])).toEqual([
      'adapters may not import handlers',
    ])
  })

  it('rejects the HTTP contract importing anything but domain, zod and itself', () => {
    expect(
      rules([
        imp('adapters/http/contract/trip.ts', '../../../application/trips/TripUseCases.js'),
        imp('adapters/http/contract/trip.ts', '../errors.js'),
        imp('adapters/http/contract/trip.ts', 'jose'),
      ]),
    ).toHaveLength(3)
  })

  it('rejects AWS SDK imports outside the adapters that talk to AWS and the composition root', () => {
    expect(rules([imp('adapters/http/handler.ts', '@aws-sdk/client-ssm')])).toEqual([
      'AWS SDK imports stay in adapters/dynamo, adapters/auth, adapters/ssm and handlers',
    ])
    expect(rules([imp('adapters/push/ApnsSender.ts', '@aws-sdk/client-ssm')])).toHaveLength(1)
  })

  it('names the offending file and import in the message', () => {
    const [v] = checkImports([imp('domain/trips/Trip.ts', 'zod')])
    expect(formatViolation(v!)).toBe("domain/trips/Trip.ts imports 'zod': domain may import only domain")
  })
})

describe('architecture reader', () => {
  it('reads static, type, re-export and dynamic imports, and ignores comments', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { readImports } = await import('./helpers/importRules.js')
    const dir = mkdtempSync(join(tmpdir(), 'arch-'))
    mkdirSync(join(dir, 'domain'))
    writeFileSync(
      join(dir, 'domain', 'a.ts'),
      [
        "import { a } from './a1.js'",
        "import type { B } from '../application/b.js'",
        "export { c } from 'zod'",
        "export * from './d.js'",
        "const e = await import('@aws-sdk/client-ssm')",
        "// import { z } from 'commented-out'",
        "/* import('also-commented') */",
      ].join('\n'),
    )
    expect(
      readImports(dir)
        .map((r) => r.specifier)
        .sort(),
    ).toEqual(['../application/b.js', './a1.js', './d.js', '@aws-sdk/client-ssm', 'zod'].sort())
  })
})

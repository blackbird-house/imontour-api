/**
 * The import rules of docs/architecture/layering.md as a checker over an import list, so the architecture test can
 * run it on the real `src/` and on synthetic imports (to prove it can fail).
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'

/** One import or re-export: `from` is a path under `src/` with forward slashes, `specifier` as written. */
export type ImportRef = { from: string; specifier: string }

export type Violation = { from: string; specifier: string; rule: string }

/** Frameworks that the application layer must not import, by package name or scope prefix. */
const APPLICATION_FORBIDDEN = ['@aws-sdk/', 'jose', 'zod', 'hono', '@hono/', '@asteasolutions/']

const isRelative = (specifier: string) => specifier.startsWith('.')
const matches = (specifier: string, forbidden: string) =>
  forbidden.endsWith('/')
    ? specifier.startsWith(forbidden)
    : specifier === forbidden || specifier.startsWith(`${forbidden}/`)

/** The path under `src/` an import resolves to, or undefined for a package or a Node built-in. */
function resolveInternal(ref: ImportRef): string | undefined {
  if (!isRelative(ref.specifier)) return undefined
  return resolve('/src', dirname(ref.from), ref.specifier).slice('/src/'.length)
}

const layerOf = (path: string) => path.split('/')[0] ?? ''
const inside = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`)

/** Where AWS SDK clients may be imported: the adapters that talk to AWS, and the composition root. */
const AWS_SDK_HOMES = ['adapters/dynamo', 'adapters/auth', 'adapters/ssm', 'handlers']

export function checkImports(imports: readonly ImportRef[]): Violation[] {
  const violations: Violation[] = []
  for (const ref of imports) {
    const fail = (rule: string) => violations.push({ ...ref, rule })
    const target = resolveInternal(ref)
    const layer = layerOf(ref.from)

    if (layer === 'domain' && (target === undefined || layerOf(target) !== 'domain')) {
      fail('domain may import only domain')
    }
    if (layer === 'application') {
      if (target !== undefined && !['domain', 'application'].includes(layerOf(target))) {
        fail('application may import only domain (and application)')
      }
      if (target === undefined && APPLICATION_FORBIDDEN.some((f) => matches(ref.specifier, f))) {
        fail('application may not import a framework')
      }
    }
    if (layer === 'adapters' && target !== undefined && layerOf(target) === 'handlers') {
      fail('adapters may not import handlers')
    }
    if (inside(ref.from, 'adapters/http/contract')) {
      const ok =
        target !== undefined
          ? inside(target, 'adapters/http/contract') || layerOf(target) === 'domain'
          : ref.specifier === 'zod' || ref.specifier.startsWith('@asteasolutions/')
      if (!ok) fail('the HTTP contract may import only domain, zod and @asteasolutions/*')
    }
    if (
      target === undefined &&
      ref.specifier.startsWith('@aws-sdk/') &&
      layer !== 'handlers' &&
      !AWS_SDK_HOMES.some((home) => inside(ref.from, home))
    ) {
      fail('AWS SDK imports stay in adapters/dynamo, adapters/auth, adapters/ssm and handlers')
    }
  }
  return violations
}

/** Every `.ts` file under `dir`, as paths relative to it. */
function listTs(dir: string, base = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return listTs(full, base)
    return entry.name.endsWith('.ts') ? [relative(base, full).split(sep).join('/')] : []
  })
}

/** Reads every static import, `export ... from` and literal dynamic `import()` in the files under `srcDir`. */
export function readImports(srcDir: string): ImportRef[] {
  return listTs(srcDir).flatMap((from) => {
    const text = readFileSync(join(srcDir, from), 'utf8')
    return ts.preProcessFile(text, true, true).importedFiles.map(({ fileName }) => ({ from, specifier: fileName }))
  })
}

export const formatViolation = (v: Violation) => `${v.from} imports '${v.specifier}': ${v.rule}`

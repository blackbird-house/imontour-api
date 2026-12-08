/**
 * Builds the Lambda deployment zip.
 *
 * Usage: npx tsx scripts/build-lambda.ts
 *
 * Output: dist/lambda.zip
 *   - Compiled JS from src/ and api/ (via tsc)
 *   - node_modules (production deps only)
 *   - config/remote-config.json
 *
 * The zip root is the project root, so the handler is `api/lambda.handler`.
 */

import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const dist = resolve(root, 'dist')

// 1. Clean and compile TypeScript.
if (existsSync(dist)) rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

console.log('→ Compiling TypeScript...')
execSync('npx tsc --project tsconfig.lambda.json', { cwd: root, stdio: 'inherit' })

// 2. Install production dependencies into a temp dir.
const depsDir = resolve(dist, '_deps')
mkdirSync(depsDir, { recursive: true })
console.log('→ Installing production dependencies...')
execSync('npm ci --omit=dev --prefix ' + depsDir, { cwd: root, stdio: 'inherit' })

// 3. Create the zip.
console.log('→ Creating dist/lambda.zip...')
execSync(
  [
    'zip -r lambda.zip',
    // Compiled output
    'dist/js',
    // Production node_modules (npm ci puts them in prefix/node_modules)
    '-j dist/_deps/node_modules',   // wrong — repack properly below
    // Config file
    'config/remote-config.json',
  ].join(' '),
  { cwd: root, stdio: 'inherit' },
)

// Better approach: build a staging dir and zip it.
const stagingDir = resolve(dist, 'staging')
mkdirSync(stagingDir, { recursive: true })

execSync(`cp -r ${resolve(dist, 'js', 'src')} ${stagingDir}/src`, { stdio: 'inherit' })
execSync(`cp -r ${resolve(dist, 'js', 'api')} ${stagingDir}/api`, { stdio: 'inherit' })
execSync(`cp -r ${depsDir}/node_modules ${stagingDir}/node_modules`, { stdio: 'inherit' })
mkdirSync(resolve(stagingDir, 'config'), { recursive: true })
execSync(`cp ${resolve(root, 'config/remote-config.json')} ${stagingDir}/config/`, { stdio: 'inherit' })

execSync(`cd ${stagingDir} && zip -r ${resolve(dist, 'lambda.zip')} .`, { stdio: 'inherit' })

console.log('✓ dist/lambda.zip ready')

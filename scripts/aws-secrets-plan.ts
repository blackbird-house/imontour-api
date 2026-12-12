/**
 * Helper of scripts/aws-secrets.sh: reads the decrypted secrets (JSON from `sops --decrypt --output-type json`) on
 * stdin, validates them (scripts/lib/secrets.ts) and writes one `put-parameter` input per secret into <out-dir>,
 * readable only by you. Prints the parameter names, never the values.
 *
 *   sops --decrypt --output-type json secrets/dev.enc.yaml | tsx scripts/aws-secrets-plan.ts dev <out-dir>
 */

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { planSecrets } from './lib/secrets.js'

const [stage, outDir] = process.argv.slice(2)
if (!stage || !outDir) {
  console.error('usage: aws-secrets-plan.ts <dev|staging|prod> <out-dir>')
  process.exit(2)
}

const chunks: Buffer[] = []
for await (const chunk of process.stdin) chunks.push(chunk as Buffer)

try {
  const puts = planSecrets(stage, JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
  puts.forEach((put, i) => {
    writeFileSync(join(outDir, `${String(i).padStart(2, '0')}.json`), JSON.stringify(put), { mode: 0o600 })
    console.log(put.Name)
  })
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}

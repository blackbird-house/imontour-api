/**
 * Secrets for SSM Parameter Store, used by scripts/aws-secrets.sh (plan Phase 5.1).
 *
 * `secrets/<env>.enc.yaml` is a flat SOPS-encrypted mapping from a parameter name under `/imontour/<env>/` to its
 * value, for example `apple/team-id: ...`. Only the names the functions read (USERS_SECRETS and ADMIN_SECRETS in
 * src/handlers/container.ts) are allowed, so a typo fails here instead of leaving a feature silently off.
 */

import { parse } from 'yaml'
import { ADMIN_SECRETS, USERS_SECRETS } from '../../src/handlers/container.js'

export const SECRET_NAMES: readonly string[] = [...Object.keys(USERS_SECRETS), ...Object.keys(ADMIN_SECRETS)]

const STAGES = ['dev', 'staging', 'prod'] as const

/** Groups that only work together: all of them or none (see README, Variables). */
const ALL_OR_NONE = ['apple/', 'apns/'] as const

const ADMIN_KEY_MIN = 32

/** The input of one `aws ssm put-parameter --cli-input-json` call. */
export type SsmPut = {
  Name: string
  Value: string
  Type: 'SecureString'
  Tier: 'Standard'
  Overwrite: true
}

/** Validates the decrypted file and returns one put per secret, sorted by name. Throws on anything off. */
export function planSecrets(stage: string, decrypted: unknown): SsmPut[] {
  if (!(STAGES as readonly string[]).includes(stage)) throw new Error(`unknown stage "${stage}"`)
  if (typeof decrypted !== 'object' || decrypted === null || Array.isArray(decrypted)) {
    throw new Error('the secrets file must be a mapping of name: value')
  }
  const entries = Object.entries(decrypted as Record<string, unknown>)
  const problems: string[] = []
  for (const [name, value] of entries) {
    if (!SECRET_NAMES.includes(name)) problems.push(`${name}: no function reads this name`)
    else if (typeof value !== 'string' || value.trim() === '')
      problems.push(`${name}: must be a non-empty string (quote numbers in YAML)`)
  }
  const names = entries.map(([name]) => name)
  for (const prefix of ALL_OR_NONE) {
    const group = SECRET_NAMES.filter((n) => n.startsWith(prefix))
    const present = group.filter((n) => names.includes(n))
    if (present.length > 0 && present.length < group.length) {
      problems.push(`${prefix}*: give all of ${group.join(', ')} or none`)
    }
  }
  const admin = (decrypted as Record<string, unknown>)['admin-api-key']
  if (typeof admin === 'string' && admin.length < ADMIN_KEY_MIN) {
    problems.push(`admin-api-key: must be at least ${ADMIN_KEY_MIN} characters`)
  }
  if (problems.length) throw new Error(problems.join('\n'))

  return entries
    .map(([name, value]) => ({
      Name: `/imontour/${stage}/${name}`,
      Value: value as string,
      Type: 'SecureString' as const,
      Tier: 'Standard' as const,
      Overwrite: true as const,
    }))
    .sort((a, b) => a.Name.localeCompare(b.Name))
}

/** What is wrong with a file that should be SOPS-encrypted YAML: empty when every value is encrypted. */
export function encryptionProblems(text: string): string[] {
  const doc: unknown = parse(text)
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return ['not a YAML mapping']
  const { sops, ...values } = doc as Record<string, unknown>
  const problems: string[] = []
  if (typeof sops !== 'object' || sops === null) problems.push('no sops metadata')
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== 'string' || !value.startsWith('ENC[')) problems.push(`${name} is not encrypted`)
  }
  return problems
}

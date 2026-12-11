/**
 * SSM Parameter Store adapter for SecretSource: SecureString parameters read by exact name with GetParameters,
 * decrypted with the AWS-managed `aws/ssm` key. The functions' policies are SAM's SSMParameterReadPolicy, which
 * would also allow GetParametersByPath, but names are listed and read exactly so a function only ever asks for
 * its own parameters.
 * The SDK client is loaded on first use, so functions that read no secrets never load it.
 */

import type { SSMClient } from '@aws-sdk/client-ssm'
import type { SecretSource } from '../../application/ports/SecretSource.js'

/** GetParameters takes at most 10 names per call. */
const MAX_NAMES_PER_CALL = 10

export class SsmSecretSource implements SecretSource {
  constructor(private client?: Pick<SSMClient, 'send'>) {}

  async get(names: readonly string[]): Promise<Record<string, string>> {
    const { GetParametersCommand, SSMClient } = await import('@aws-sdk/client-ssm')
    this.client ??= new SSMClient({})
    const values: Record<string, string> = {}
    for (let i = 0; i < names.length; i += MAX_NAMES_PER_CALL) {
      const { Parameters } = await this.client.send(
        new GetParametersCommand({ Names: names.slice(i, i + MAX_NAMES_PER_CALL), WithDecryption: true }),
      )
      // Names that do not exist come back in InvalidParameters: they are simply absent (not configured).
      for (const p of Parameters ?? []) if (p.Name && p.Value !== undefined) values[p.Name] = p.Value
    }
    return values
  }
}

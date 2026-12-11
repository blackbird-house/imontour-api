/**
 * Driven port: secrets read once at cold start (Apple and APNs keys, the admin API key).
 * Implemented by adapters/ssm/SsmSecretSource (SSM Parameter Store SecureStrings); tests use an in-memory map.
 */
export interface SecretSource {
  /** The values of the named secrets. A name with no secret is absent from the result, never an error. */
  get(names: readonly string[]): Promise<Record<string, string>>
}

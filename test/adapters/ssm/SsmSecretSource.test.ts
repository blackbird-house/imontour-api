import { GetParametersCommand, type SSMClient } from '@aws-sdk/client-ssm'
import { describe, expect, it } from 'vitest'
import { SsmSecretSource } from '../../../src/adapters/ssm/SsmSecretSource.js'

/** An SSM client that knows `stored` and records each GetParameters input. */
function fakeSsm(stored: Record<string, string>) {
  const calls: { Names?: string[]; WithDecryption?: boolean }[] = []
  const client = {
    async send(command: GetParametersCommand) {
      expect(command).toBeInstanceOf(GetParametersCommand)
      calls.push(command.input)
      const names = command.input.Names ?? []
      return {
        Parameters: names.filter((n) => n in stored).map((n) => ({ Name: n, Value: stored[n], Type: 'SecureString' })),
        InvalidParameters: names.filter((n) => !(n in stored)),
      }
    },
  } as unknown as Pick<SSMClient, 'send'>
  return { client, calls }
}

describe('SsmSecretSource', () => {
  it('reads SecureStrings by exact name, decrypted, and leaves missing ones out', async () => {
    const { client, calls } = fakeSsm({ '/imontour/dev/admin-api-key': 'secret' })
    const values = await new SsmSecretSource(client).get(['/imontour/dev/admin-api-key', '/imontour/dev/nope'])
    expect(values).toEqual({ '/imontour/dev/admin-api-key': 'secret' })
    expect(calls).toEqual([{ Names: ['/imontour/dev/admin-api-key', '/imontour/dev/nope'], WithDecryption: true }])
  })

  it('asks for at most 10 names per call', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `/p/n${i}`)
    const { client, calls } = fakeSsm(Object.fromEntries(names.map((n) => [n, n.toUpperCase()])))
    const values = await new SsmSecretSource(client).get(names)
    expect(calls.map((c) => c.Names?.length)).toEqual([10, 2])
    expect(Object.keys(values)).toHaveLength(12)
  })

  it('makes no call for no names', async () => {
    const { client, calls } = fakeSsm({})
    expect(await new SsmSecretSource(client).get([])).toEqual({})
    expect(calls).toHaveLength(0)
  })
})

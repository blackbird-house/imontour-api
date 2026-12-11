/**
 * File-system adapter for RemoteConfigSource.
 * Reads and parses the config file on every call; edits apply without a restart.
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { RemoteConfigSource } from '../../application/ports/RemoteConfigSource.js'

export class FileRemoteConfigSource implements RemoteConfigSource {
  constructor(private readonly filePath: string) {}

  async get(): Promise<{ body: unknown; version: string }> {
    const raw = await readFile(this.filePath)
    const version = createHash('sha256').update(raw).digest('hex').slice(0, 16)
    return { body: JSON.parse(raw.toString('utf8')) as unknown, version }
  }
}

/**
 * File-system adapter for RemoteConfigPort.
 * Reads and parses the config file on every call; edits apply without a restart.
 */

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { RemoteConfigPort } from '../../application/ports/RemoteConfigSource.js'

export class FileRemoteConfigAdapter implements RemoteConfigPort {
  constructor(private readonly filePath: string) {}

  async get(): Promise<{ body: unknown; etag: string }> {
    const raw = await readFile(this.filePath)
    const etag = `"${createHash('sha256').update(raw).digest('hex').slice(0, 16)}"`
    return { body: JSON.parse(raw.toString('utf8')) as unknown, etag }
  }
}

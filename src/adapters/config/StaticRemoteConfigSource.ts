/**
 * RemoteConfigSource over a document bundled into the function (config/remote-config.json, imported by the
 * system function: esbuild ships only the bundle, so there is no file to read at run time). The version is a
 * hash of the document, so the ETag changes whenever a deploy changes the config.
 */

import { createHash } from 'node:crypto'
import type { RemoteConfigSource } from '../../application/ports/RemoteConfigSource.js'

export class StaticRemoteConfigSource implements RemoteConfigSource {
  private readonly version: string

  constructor(private readonly document: unknown) {
    this.version = createHash('sha256').update(JSON.stringify(document)).digest('hex').slice(0, 16)
  }

  async get(): Promise<{ body: unknown; version: string }> {
    return { body: this.document, version: this.version }
  }
}

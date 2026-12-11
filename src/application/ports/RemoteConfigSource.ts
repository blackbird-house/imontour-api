/** Driven port: the remote config document. Implemented by adapters/config/StaticRemoteConfigSource (the document bundled into the function). */
export interface RemoteConfigSource {
  /** The document, and a version that changes whenever the document does (the HTTP adapter's ETag). */
  get(): Promise<{ body: unknown; version: string }>
}

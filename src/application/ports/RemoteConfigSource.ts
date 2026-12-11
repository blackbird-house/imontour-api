/** Driven port: the remote config document and its ETag. Implemented by adapters/config/FileRemoteConfigSource. */
export interface RemoteConfigSource {
  get(): Promise<{ body: unknown; etag: string }>
}

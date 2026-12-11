/** Port: provides the remote config document and its ETag. */
export interface RemoteConfigPort {
  get(): Promise<{ body: unknown; etag: string }>
}

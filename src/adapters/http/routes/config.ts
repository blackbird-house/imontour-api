/** GET /v1/config (the system function, public): the remote config document with an ETag, 304 when unchanged. */

import type { RemoteConfigSource } from '../../../application/ports/RemoteConfigSource.js'
import { header } from '../event.js'
import { formatEtag, matchesIfNoneMatch } from '../etag.js'
import type { RouteTable } from '../handler.js'
import { json, noContent } from '../response.js'

export type ConfigRoutesDeps = { remoteConfig: RemoteConfigSource }

export function configRoutes({ remoteConfig }: ConfigRoutesDeps): RouteTable {
  return {
    'GET /v1/config': async (event) => {
      const { body, version } = await remoteConfig.get()
      const etag = formatEtag(version)
      const headers = { etag, 'cache-control': 'no-cache' }
      if (matchesIfNoneMatch(header(event, 'if-none-match'), etag)) return noContent(headers, 304)
      return json(200, body, headers)
    },
  }
}

/**
 * POST /v1/admin/export (the admin function): the operator-only data export. Not behind Cognito: it checks its
 * own API key (a Bearer token compared in constant time), then a 4 KB body limit. Without a configured key the
 * route answers the JSON 404, as if it did not exist. Not part of the published contract (openapi.yaml).
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { ExportUserData } from '../../../application/admin/ExportUserData.js'
import { UnauthorizedError } from '../../../application/ports/IdentityVerifier.js'
import { bodyBytes } from '../body.js'
import { HttpError, notFoundResponse } from '../errors.js'
import { header, type HttpEvent } from '../event.js'
import { limitBody, type RouteTable } from '../handler.js'
import { json } from '../response.js'

/** Largest export request accepted: it only carries an email address. */
export const ADMIN_MAX_BODY_BYTES = 4 * 1024

export type AdminRoutesDeps = { exportUserData: ExportUserData; apiKey: string | undefined }

const exportRequest = z.object({ email: z.string().trim().min(3).max(320) })

function sameSecret(given: string, expected: string): boolean {
  const digest = (v: string) => createHash('sha256').update(v).digest()
  return timingSafeEqual(digest(given), digest(expected))
}

/** The body as JSON whatever its content type, or null when it does not parse. */
function jsonOrNull(event: HttpEvent): unknown {
  try {
    return JSON.parse(bodyBytes(event).toString('utf8'))
  } catch {
    return null
  }
}

export function adminRoutes({ exportUserData, apiKey }: AdminRoutesDeps): RouteTable {
  const exportRoute = limitBody(async (event, { requestId }) => {
    const parsed = exportRequest.safeParse(jsonOrNull(event))
    if (!parsed.success) throw new HttpError(422, 'unprocessable', 'body: expected {"email": "..."}')
    const result = await exportUserData.execute({ email: parsed.data.email })
    // Ids only: the email never goes into the log.
    console.info(`admin export: users ${result.users.map((f) => f.user.id).join(',')} (request ${requestId})`)
    return json(200, result, {
      'cache-control': 'no-store',
      'content-disposition': `attachment; filename="imontour-export-${result.exportedAt.slice(0, 10)}.json"`,
    })
  }, ADMIN_MAX_BODY_BYTES)

  return {
    'POST /v1/admin/export': async (event, ctx) => {
      if (!apiKey) return notFoundResponse()
      const given = header(event, 'authorization') ?? ''
      const token = given.startsWith('Bearer ') ? given.slice('Bearer '.length) : ''
      if (!token || !sameSecret(token, apiKey)) throw new UnauthorizedError()
      return exportRoute(event, ctx)
    },
  }
}

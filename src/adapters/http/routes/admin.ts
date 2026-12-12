/**
 * The operator-only routes of the admin function: POST /v1/admin/export (data export) and
 * POST /v1/admin/announcements (docs/push/decisions.md, decision 5). Not behind Cognito: they check the
 * function's own API key (a Bearer token compared in constant time), then a body limit. Without a configured
 * key they answer the JSON 404, as if they did not exist. Not part of the published contract (openapi.yaml).
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { ExportUserData } from '../../../application/admin/ExportUserData.js'
import type { CreateAnnouncement } from '../../../application/push/CreateAnnouncement.js'
import { UnauthorizedError } from '../../../application/ports/IdentityVerifier.js'
import { bodyBytes } from '../body.js'
import { describeZodError, HttpError, notFoundResponse, unprocessable } from '../errors.js'
import { header, type HttpEvent } from '../event.js'
import { limitBody, type Route, type RouteTable } from '../handler.js'
import { json } from '../response.js'
import { announcementRequest } from '../contract/announcement.js'

/** Largest export request accepted: it only carries an email address. */
export const ADMIN_MAX_BODY_BYTES = 4 * 1024

/** Largest announcement accepted. It also bounds the stored item, which every cursor save rewrites. */
export const ANNOUNCEMENT_MAX_BODY_BYTES = 8 * 1024

export type AdminRoutesDeps = {
  exportUserData: ExportUserData
  createAnnouncement: CreateAnnouncement
  apiKey: string | undefined
}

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

export function adminRoutes({ exportUserData, createAnnouncement, apiKey }: AdminRoutesDeps): RouteTable {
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

  const announcementRoute = limitBody(async (event, { requestId }) => {
    const parsed = announcementRequest.safeParse(jsonOrNull(event))
    if (!parsed.success) throw unprocessable(describeZodError(parsed.error, 'body'))
    const result = await createAnnouncement.execute(parsed.data)
    if (result.dryRun) return json(200, result)
    // Counts and ids only: the words never go into the log.
    console.info(
      `admin announcement ${result.id}: ${result.devices} device(s), send at ${result.sendAt.toISOString()} (request ${requestId})`,
    )
    return json(202, { id: result.id, sendAt: result.sendAt.toISOString(), devices: result.devices })
  }, ANNOUNCEMENT_MAX_BODY_BYTES)

  /** The route behind the operator key. */
  const operatorOnly =
    (route: Route): Route =>
    async (event, ctx) => {
      if (!apiKey) return notFoundResponse()
      const given = header(event, 'authorization') ?? ''
      const token = given.startsWith('Bearer ') ? given.slice('Bearer '.length) : ''
      if (!token || !sameSecret(token, apiKey)) throw new UnauthorizedError()
      return route(event, ctx)
    }

  return {
    'POST /v1/admin/export': operatorOnly(exportRoute),
    'POST /v1/admin/announcements': operatorOnly(announcementRoute),
  }
}

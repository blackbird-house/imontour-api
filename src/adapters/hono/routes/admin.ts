/**
 * Operator-only admin routes. Only mounted when ADMIN_API_KEY is set.
 * Uses a no-framework export service — no domain service needed here.
 */

import { createHash, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { HttpApiError, payloadTooLarge } from '../http/errors.js'
import { UnauthorizedError } from '../../../application/ports/IdentityVerifier.js'
import type { UserExportReader } from '../../../application/admin/UserExportReader.js'

function sameSecret(given: string, expected: string): boolean {
  const digest = (v: string) => createHash('sha256').update(v).digest()
  return timingSafeEqual(digest(given), digest(expected))
}

const exportRequest = z.object({ email: z.string().trim().min(3).max(320) })

export function adminRoutes(exporter: UserExportReader, apiKey: string): Hono {
  const app = new Hono()

  app.use('*', async (c, next) => {
    const header = c.req.header('Authorization') ?? ''
    const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
    if (!token || !sameSecret(token, apiKey)) throw new UnauthorizedError()
    await next()
  })

  app.post(
    '/export',
    bodyLimit({
      maxSize: 4 * 1024,
      onError: () => {
        throw payloadTooLarge()
      },
    }),
    async (c) => {
      const parsed = exportRequest.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) throw new HttpApiError(422, 'unprocessable', 'body: expected {"email": "..."}')
      const found = await exporter.findByEmail(parsed.data.email)
      if (found.length === 0) throw new HttpApiError(404, 'not_found', 'Not found')
      console.info(
        `admin export: users ${found.map((f) => f.user.id).join(',')} (request ${c.get('requestId') ?? '-'})`,
      )
      return c.json({ exportedAt: new Date().toISOString(), users: found }, 200, {
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="imontour-export-${new Date().toISOString().slice(0, 10)}.json"`,
      })
    },
  )

  return app
}

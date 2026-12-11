/**
 * User/account HTTP routes. Delegates to UserService. Route definitions: ../contract/me.ts.
 */

import type { OpenAPIHono } from '@hono/zod-openapi'
import type { AuthVariables } from '../middleware/auth.js'
import type { UserService } from '../../../application/users/UserService.js'
import type { AppleTokenRevoker } from '../../../application/ports/AppleTokenRevoker.js'
import type { IdentityProviderAdmin } from '../../../application/ports/IdentityProviderAdmin.js'
import { deleteMe, getMe, updateMe } from '../contract/me.js'

export type MeApp = OpenAPIHono<{ Variables: AuthVariables }>

export function registerMeRoutes(
  app: MeApp,
  service: UserService,
  identityAdmin: IdentityProviderAdmin,
  appleRevoker: AppleTokenRevoker,
): void {
  app.openapi(getMe, async (c) => {
    const user = await service.get({ userId: c.get('userId') })
    return c.json(user, 200)
  })

  app.openapi(updateMe, async (c) => {
    const user = await service.update({ userId: c.get('userId'), patch: c.req.valid('json') })
    return c.json(user, 200)
  })

  app.openapi(deleteMe, async (c) => {
    const appleCode = c.req.valid('header')['X-Apple-Authorization-Code']?.trim()

    await service.deleteAccount({
      userId: c.get('userId'),
      onIdentityDeleted: (identity) => identityAdmin.deleteIdentity(identity),
    })

    if (appleCode) {
      await appleRevoker.revoke(appleCode).catch((err: unknown) => {
        console.error('apple token revoke failed', err)
      })
    }

    return c.body(null, 204)
  })
}

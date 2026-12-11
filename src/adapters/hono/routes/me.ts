/**
 * User/account HTTP routes. Delegates to the user use cases. Route definitions: ../contract/me.ts.
 */

import type { OpenAPIHono } from '@hono/zod-openapi'
import type { AuthVariables } from '../middleware/auth.js'
import type { UserUseCases } from '../../../application/users/UserUseCases.js'
import { deleteMe, getMe, updateMe } from '../contract/me.js'

export type MeApp = OpenAPIHono<{ Variables: AuthVariables }>

export function registerMeRoutes(app: MeApp, users: UserUseCases): void {
  app.openapi(getMe, async (c) => {
    const user = await users.getMe.execute({ userId: c.get('userId') })
    return c.json(user, 200)
  })

  app.openapi(updateMe, async (c) => {
    const user = await users.updateMe.execute({ userId: c.get('userId'), patch: c.req.valid('json') })
    return c.json(user, 200)
  })

  app.openapi(deleteMe, async (c) => {
    await users.deleteAccount.execute({
      userId: c.get('userId'),
      appleAuthorizationCode: c.req.valid('header')['X-Apple-Authorization-Code'],
    })
    return c.body(null, 204)
  })
}

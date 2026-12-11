/**
 * The signed-in user's routes (the users function). Delegates to the user use cases.
 * The operations are declared in ../contract/operations.ts.
 */

import type { UserUseCases } from '../../../application/users/UserUseCases.js'
import { withAuth, type Authenticator } from '../auth.js'
import { parseHeaders, parseJsonBody } from '../body.js'
import { deleteMe } from '../contract/operations.js'
import { updateUserSchema } from '../contract/user.js'
import { limitBody, type RouteTable } from '../handler.js'
import { json, noContent } from '../response.js'

export type MeRoutesDeps = { users: UserUseCases; authenticate: Authenticator }

export function meRoutes({ users, authenticate }: MeRoutesDeps): RouteTable {
  return {
    'GET /v1/me': withAuth(authenticate, async (_event, { userId }) => {
      return json(200, await users.getMe.execute({ userId }))
    }),

    'PATCH /v1/me': withAuth(
      authenticate,
      limitBody(async (event, { userId }) => {
        const patch = parseJsonBody(event, updateUserSchema)
        return json(200, await users.updateMe.execute({ userId, patch }))
      }),
    ),

    // No body limit: DELETE never reads a body.
    'DELETE /v1/me': withAuth(authenticate, async (event, { userId }) => {
      const headers = parseHeaders(event, deleteMe.request.headers)
      await users.deleteAccount.execute({
        userId,
        appleAuthorizationCode: headers['X-Apple-Authorization-Code'],
      })
      return noContent()
    }),
  }
}

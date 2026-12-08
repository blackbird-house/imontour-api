/**
 * User/account HTTP routes. Delegates to UserService.
 */

import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi'
import type { AuthVariables } from '../middleware/auth.js'
import type { UserService } from '../../domain/users/UserService.js'
import type { AppleRevoker } from '../../auth/AppleRevoker.js'
import type { IdentityProviderAdmin } from '../../auth/IdentityProviderAdmin.js'
import { errorSchema } from '../../schemas/trip.js'
import { updateUserSchema, userSchema } from '../../schemas/user.js'

export type MeApp = OpenAPIHono<{ Variables: AuthVariables }>

const errorResp = (d: string) => ({ description: d, content: { 'application/json': { schema: errorSchema } } })
const common = { tags: ['Me'], security: [{ bearerAuth: [] }] }
const stdErrors = {
  401: errorResp('Missing or invalid bearer token.'),
  500: errorResp('Unexpected server error.'),
  503: errorResp('Auth service unreachable. Retry; do not sign the user out.'),
}

export function registerMeRoutes(
  app: MeApp,
  service: UserService,
  identityAdmin: IdentityProviderAdmin,
  appleRevoker: AppleRevoker,
): void {
  app.openapi(createRoute({ ...common, operationId: 'getMe', method: 'get', path: '/v1/me', summary: 'Get the signed-in user profile', responses: { 200: { description: 'The profile.', content: { 'application/json': { schema: userSchema } } }, 404: errorResp('User not found.'), ...stdErrors } }), async (c) => {
    const user = await service.get({ userId: c.get('userId') })
    return c.json(user, 200)
  })

  app.openapi(createRoute({ ...common, operationId: 'updateMe', method: 'patch', path: '/v1/me', summary: 'Update the profile', request: { body: { required: true, description: 'Fields to change.', content: { 'application/json': { schema: updateUserSchema } } } }, responses: { 200: { description: 'The updated profile.', content: { 'application/json': { schema: userSchema } } }, 400: errorResp('Malformed JSON.'), 404: errorResp('User not found.'), 413: errorResp('Body > 1 MB.'), 415: errorResp('Not application/json.'), 422: errorResp('Schema violation.'), ...stdErrors } }), async (c) => {
    const user = await service.update({ userId: c.get('userId'), patch: c.req.valid('json') })
    return c.json(user, 200)
  })

  app.openapi(createRoute({ ...common, operationId: 'deleteMe', method: 'delete', path: '/v1/me', summary: 'Delete the account', request: { headers: z.object({ 'X-Apple-Authorization-Code': z.string().max(2048).optional() }) }, responses: { 204: { description: 'Deleted.' }, ...stdErrors } }), async (c) => {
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

// OpenAPI contract for /v1/me: schemas and route definitions only, no handlers.
// The text here is what openapi.yaml publishes; keep it in step with the handlers.

import { createRoute, z } from '@hono/zod-openapi'
import { errorSchema } from '../../http/contract/trip.js'
import { updateUserSchema, userSchema } from '../../http/contract/user.js'

export const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: errorSchema } },
})

export const errors = {
  badRequest: errorResponse('Malformed JSON.'),
  unauthorized: errorResponse('Missing or invalid bearer token.'),
  notFound: errorResponse(
    'The user row disappeared between sign-in and this call (a race with a concurrent delete). A token that is ' +
      'still valid after the account was deleted does not get this: it starts a fresh, empty account instead.',
  ),
  payloadTooLarge: errorResponse('Request body larger than 1 MB.'),
  unsupportedMediaType: errorResponse('Request body is not application/json.'),
  unprocessable: errorResponse('Body is valid JSON but violates the schema.'),
  internal: errorResponse('Unexpected server error.'),
  serviceUnavailable: errorResponse(
    'The token could not be checked because the auth key service is unreachable. Retry later; do not sign the user out.',
  ),
}

export const common = { tags: ['Me'], security: [{ bearerAuth: [] }] }

export const getMe = createRoute({
  ...common,
  operationId: 'getMe',
  method: 'get',
  path: '/v1/me',
  summary: 'Get the signed-in user profile',
  description: 'The user is created on the first authenticated request, so this never answers 404 for a fresh sign-in.',
  responses: {
    200: { description: 'The profile.', content: { 'application/json': { schema: userSchema } } },
    401: errors.unauthorized,
    404: errors.notFound,
    500: errors.internal,
    503: errors.serviceUnavailable,
  },
})

export const updateMe = createRoute({
  ...common,
  operationId: 'updateMe',
  method: 'patch',
  path: '/v1/me',
  summary: 'Update the profile',
  description: 'Changes `displayName` and/or `locale`. Absent fields are unchanged; `null` clears a field.',
  request: {
    body: {
      required: true,
      description: 'The fields to change; at least one.',
      content: { 'application/json': { schema: updateUserSchema } },
    },
  },
  responses: {
    200: { description: 'The updated profile.', content: { 'application/json': { schema: userSchema } } },
    400: errors.badRequest,
    401: errors.unauthorized,
    404: errors.notFound,
    413: errors.payloadTooLarge,
    415: errors.unsupportedMediaType,
    422: errors.unprocessable,
    500: errors.internal,
    503: errors.serviceUnavailable,
  },
})

export const deleteMe = createRoute({
  ...common,
  operationId: 'deleteMe',
  method: 'delete',
  path: '/v1/me',
  summary: 'Delete the account',
  description:
    'Permanently deletes the user and all their trips, then asks the identity provider to delete the sign-in ' +
    'account. Provider cleanup is best effort: a failure is logged and does not fail the request. Not undoable. ' +
    'An app that signed the user in with Apple must send `X-Apple-Authorization-Code`, obtained by asking Apple ' +
    'for a fresh authorization at deletion time (a code is single-use and expires after about 5 minutes); the ' +
    "server uses it to revoke the user's Sign in with Apple token, as Apple requires. Revoking is also best effort. " +
    'Idempotent: repeating the call with a token that is still valid (for example after a lost answer) is ' +
    'again 204; there is no 404 here. Send the Apple code again on a retry, since the first one may have been used.',
  request: {
    headers: z.object({
      'X-Apple-Authorization-Code': z
        .string()
        .max(2048)
        .optional()
        .openapi({ description: 'Fresh Sign in with Apple authorization code. Omit for other sign-in methods.' }),
    }),
  },
  responses: {
    204: { description: 'Deleted.' },
    401: errors.unauthorized,
    500: errors.internal,
    503: errors.serviceUnavailable,
  },
})

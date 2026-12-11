# Serverless migration, Phase 1: tests removed and behaviours to port

Phase 1 deleted these tests because the code they exercised (the old Hono app on Postgres/Supabase) is gone. They can be read at commit `b422991` (`git show b422991:<path>`).
Phase 3 (plain Lambda handlers) ports the behaviours in **To port** as handler and adapter tests; **Obsolete** ones need no replacement.

## To port

### `test/routes/trips.test.ts` (48 tests)

Trips routes: list/paging/cursor, create, get, replace with If-Match (412/428), rename, delete, ETag

- POST /v1/trips > creates an empty trip from a name-only body
- POST /v1/trips > creates an unnamed trip from an empty body object
- POST /v1/trips > keeps the client id and destination ids for a full trip, in array order
- POST /v1/trips > treats {name, destinations: []} as a full trip (client id kept)
- POST /v1/trips > keeps the client id in a body without destinations (empty trip)
- POST /v1/trips > rejects schemaVersion 2 in a body without destinations with 422
- POST /v1/trips > validates destinations when the key is present
- POST /v1/trips > rejects a non-array destinations with 422
- POST /v1/trips > rejects a name of the wrong type with 422 naming the path
- POST /v1/trips > rejects schemaVersion above the known version with 422
- POST /v1/trips > rejects 201 destinations with 422
- POST /v1/trips > rejects malformed JSON with 400
- POST /v1/trips > treats a request with no Content-Type and no body as {} (201 empty trip, no server error)
- POST /v1/trips > rejects destinations: null with 422 naming destinations
- POST /v1/trips > rejects a non-JSON content type with 415
- POST /v1/trips > rejects a JSON body that is not an object with 422
- POST /v1/trips > rejects a body over 1 MB with 413
- POST /v1/trips > rejects a duplicate id for the same user with 409, but not for another user
- POST /v1/trips > drops unknown fields at the top level and inside destinations
- text Postgres cannot store > PATCH with a NUL in name is 422
- text Postgres cannot store > keeps a well-formed surrogate pair (emoji) unchanged
- unknown enum-like values > round-trip unchanged through POST, GET and PUT
- GET /v1/trips/{id} > returns the trip with its ETag
- GET /v1/trips/{id} > is 404 for a missing trip
- GET /v1/trips/{id} > is 404 for another user's trip
- GET /v1/trips > returns summaries with exactly the summary keys
- GET /v1/trips > paginates across 3 pages with limit=2, newest first, no duplicates
- GET /v1/trips > defaults to a limit of 20
- GET /v1/trips > accepts limit=100 and limit=1
- PUT /v1/trips/{id} > requires If-Match (428)
- PUT /v1/trips/{id} > treats a weak If-Match (what a compressing CDN hands clients) like the strong one
- PUT /v1/trips/{id} > is 412 with the current revision when stale
- PUT /v1/trips/{id} > replaces the trip, bumps the revision and returns the new ETag
- PUT /v1/trips/{id} > ignores revision, updatedAt and id in the body
- PUT /v1/trips/{id} > is 404 for a missing trip
- PUT /v1/trips/{id} > rejects a schema violation with 422 and malformed JSON with 400
- PATCH /v1/trips/{id} > renames without If-Match, returns the full trip and bumps the revision
- PATCH /v1/trips/{id} > accepts name: null
- PATCH /v1/trips/{id} > honours a matching If-Match and rejects a stale one with 412
- PATCH /v1/trips/{id} > rejects a malformed If-Match with 400
- PATCH /v1/trips/{id} > rejects {} with 422
- PATCH /v1/trips/{id} > rejects malformed JSON with 400
- PATCH /v1/trips/{id} > is 404 for a missing trip
- DELETE /v1/trips/{id} > returns 204 with no body, then the trip is gone
- user isolation > user B can never see or change user A's trip
- auth key service outage > answers 503 service_unavailable, not 401
- unknown routes > return a JSON 404
- unexpected failures > returns a JSON 500 without leaking details

### `test/routes/me.test.ts` (22 tests)

/v1/me: get, update, delete account, Apple revoke

- GET /v1/me > provisions the user on the first authenticated request and returns the profile
- GET /v1/me > returns the same user on every request for the same identity
- GET /v1/me > copies the token email on provisioning
- GET /v1/me > gives different identities different users
- GET /v1/me > creates one user for concurrent first requests
- GET /v1/me > is 401 without a token or with a bad one, and creates nobody
- GET /v1/me > is 503, not 401, when the auth key service is down
- GET /v1/me > scopes trips to the internal user: the same identity sees its trips, another does not
- PATCH /v1/me > updates displayName and locale
- PATCH /v1/me > changes only the fields sent, and null clears
- PATCH /v1/me > strips unknown fields: id and email cannot be changed
- PATCH /v1/me > accepts a 100 character displayName and an underscore locale
- PATCH /v1/me > is 400 for malformed JSON, 415 for another content type, 413 above 1 MB, 401 without a token
- DELETE /v1/me > hard-deletes the user and their trips, leaves other users alone, and cleans up at the provider
- DELETE /v1/me > still answers 204 when the provider cleanup fails
- DELETE /v1/me > revokes the Apple grant when the app sends an authorization code, and ignores it otherwise
- DELETE /v1/me > still answers 204 when the Apple revoke fails, and logs it
- DELETE /v1/me > does not apply the body limit to DELETE
- DELETE /v1/me > is 401 without a token
- DELETE /v1/me > is idempotent: repeating the delete with a still-valid token is 204 again and leaves no account behind
- DELETE /v1/me > a still-valid token after deletion starts a fresh, empty account
- unexpected failures > returns a JSON 500 without leaking details when the user lookup fails

### `test/routes/bodylimit.test.ts` (1 tests)

Body limit (413)

- body limit scope > does not apply to DELETE: an oversized body still reaches the handler (404)

### `test/routes/config.test.ts` (8 tests)

GET /v1/config: ETag, If-None-Match, 304, errors

- GET /v1/config > serves the document with an ETag and no token
- GET /v1/config > answers 304 with an empty body when If-None-Match matches
- GET /v1/config > accepts weak, list and wildcard If-None-Match forms
- GET /v1/config > changes the ETag when the file content changes
- GET /v1/config > serves the file verbatim without validating it
- GET /v1/config > returns a JSON 500 when the file is missing or unparsable
- GET /v1/config > stays public while /v1/trips still requires a token
- GET /v1/config > is documented as a public endpoint

### `test/routes/health.test.ts` (6 tests)

GET /v1/health: ok, unavailable, timeout

- GET /v1/health > answers 200 {status:ok} without a token and is never cached
- GET /v1/health > answers 503 {status:unavailable} when the database fails, without leaking the reason
- GET /v1/health > answers 503 when the database does not answer in time
- GET /v1/health > is documented as a public endpoint
- X-Request-Id > is set on every response, including errors and 404s
- X-Request-Id > is quoted in the log line of an unexpected 500

### `test/routes/admin.test.ts` (7 tests)

Admin export: API key check, body, not found

- POST /v1/admin/export > returns the user, identities and full trips, matching the email case-insensitively
- POST /v1/admin/export > is 404 for an address we hold nothing for
- POST /v1/admin/export > rejects a missing, wrong or user token with 401, before touching the body
- POST /v1/admin/export > is 422 for a missing email and 413 for an oversized body
- POST /v1/admin/export > does not put the email in the audit log
- POST /v1/admin/export > does not exist when no ADMIN_API_KEY is configured
- POST /v1/admin/export > is not in the OpenAPI document

### `test/routes/requestlog.test.ts` (3 tests)

Request log and request id

- request logging > is off by default
- request logging > logs method, path and status when enabled
- request logging > keeps the JSON 404 error shape for unknown routes when enabled

### `test/auth/verifier.test.ts` (39 tests)

JWT verification (now src/auth/JwtVerifier.ts has no tests): algorithms, issuer, audience, expiry, key fetch failure = 503, claim limits, bearer header parsing

- createVerifier (JWKS mode) > accepts a valid token and returns the issuer and subject
- createVerifier (JWKS mode) > keeps the subject exactly as issued (opaque, not necessarily a UUID)
- createVerifier (JWKS mode) > rejects Supabase anonymous-user tokens, but not tokens that say is_anonymous is false
- createVerifier (JWKS mode) > returns the email claim when present, and omits it otherwise
- createVerifier (JWKS mode) > ignores an email it cannot store or that is absurdly long
- createVerifier (JWKS mode) > rejects an expired token
- createVerifier (JWKS mode) > rejects the wrong audience
- createVerifier (JWKS mode) > rejects the wrong issuer
- createVerifier (JWKS mode) > rejects a token signed by a different key
- createVerifier (JWKS mode) > rejects alg none
- createVerifier (JWKS mode) > rejects garbage
- createVerifier (JWKS mode) > rejects an HS256 token when only JWKS is configured
- createVerifier (JWKS mode) > accepts a token that expired 30 s ago (clock skew)
- createVerifier (JWKS mode) > rejects a token that expired 90 s ago
- createVerifier (JWKS mode) > rejects a token without exp
- createVerifier (JWKS mode) > rejects a missing sub
- createVerifier (JWKS mode) > rejects an empty, oversized or NUL-containing sub
- createVerifier (JWKS mode) > does not leak the underlying error message
- createVerifier (secret mode) > accepts an HS256 token
- createVerifier (secret mode) > rejects an anonymous-user HS256 token
- createVerifier (secret mode) > rejects an HS256 token with the wrong secret
- createVerifier (secret mode) > rejects an HS256 token without exp
- createVerifier (secret mode) > rejects an ES256 token
- createVerifier (secret mode) > rejects the wrong issuer
- createVerifier (secret mode) > rejects the wrong audience
- createVerifier (secret mode) > rejects an expired token
- createVerifier construction > throws a plain configuration Error when no key source resolves
- createVerifier construction > accepts injected keys without any configured source
- createVerifier (key service failures) > keeps no matching key a 401
- createVerifier (local key file) > does not cache a failed key-file read: it recovers once the file exists
- bearerAuth middleware > sets userId to the resolved internal id for a valid bearer token
- bearerAuth middleware > answers 401 and creates no user for an anonymous-user token
- bearerAuth middleware > does not resolve a user for a rejected token
- bearerAuth middleware > accepts a case-insensitive scheme
- bearerAuth middleware > 401 when the header is missing
- bearerAuth middleware > 401 for Basic auth
- bearerAuth middleware > 401 for an empty bearer
- bearerAuth middleware > 401 for extra tokens
- bearerAuth middleware > 401 for an invalid token

### `test/auth/resolver.test.ts` (7 tests)

Identity to user id resolution, first request creates the user

- user resolver > provisions a user on first sight, copying the email
- user resolver > resolves the same identity to the same user, without creating more rows
- user resolver > gives different users to different subjects and to the same subject under another issuer
- user resolver > never links accounts by email
- user resolver > creates exactly one user for many concurrent first requests
- user resolver > handles concurrent first requests for different identities independently
- user resolver > stores subjects with quotes and unicode verbatim

### `test/errors.test.ts` (3 tests)

Error handler: envelope, Zod errors, HTTPException mapping

- errorHandler > maps an HTTPException with an unmapped status to http_error, with a fallback message
- errorHandler > names the body when a ZodRealError has no path, and the first failing path otherwise
- errorHandler > puts extra fields next to error and never lets them replace it

### `test/repo/trips.test.ts` (18 tests)

Trip storage semantics (Postgres): revisions, duplicates, paging order, cascade delete

- trip repository > create then get round-trips destinations incl. unknown color/type/mode and order
- trip repository > uses a provided id and stores schemaVersion
- trip repository > same user creating the same id twice throws DuplicateTripError; other user may reuse it
- trip repository > get returns null for a missing id
- trip repository > replace bumps revision to 2 and replaces content; path id wins over body id
- trip repository > replace with wrong revision is stale and leaves the row unchanged
- trip repository > replace of a missing id is missing
- trip repository > race: two replaces with the same expected revision yield one ok and one stale
- trip repository > rename without expectedRevision applies to any current revision, bumping it and updatedAt
- trip repository > rename honors expectedRevision when given
- trip repository > rename can set the name to null
- trip repository > remove deletes and reports whether a row existed
- trip repository > another user's trip behaves as missing
- trip repository > round-trips awkward strings exactly
- trip repository > stores an empty destination list and a null name
- trip repository > list > returns newest first and paginates each trip exactly once
- trip repository > list > exact-fit page has null nextCursor and summaries are built
- trip repository > list > does not list another user's trips; empty list is fine

### `test/repo/users.test.ts` (7 tests)

User storage semantics (Postgres)

- user repository > gets a profile with ISO timestamps, and null for an unknown user
- user repository > updates only the fields present and bumps updatedAt
- user repository > clears a field with null
- user repository > returns null when updating an unknown user, and the profile for an empty patch
- user repository > remove hard-deletes the user, its identities and its trips, returning the identities
- user repository > remove returns null for an unknown user
- user repository > refuses trips for a user that does not exist (foreign key)

### `test/domain/summary.test.ts` (7 tests)

Trip summary fields in the list response

- summarize > handles no destinations
- summarize > copies a null name
- summarize > uses the first three place names in array order
- summarize > takes min start and max end across destinations, not array order
- summarize > uses only the days that are present
- summarize > counts a destination with only startDay
- summarize > returns null days when none are set; duration and fuzzy month contribute nothing

## Obsolete

- `test/lifecycle.test.ts` (8 tests): App lifecycle with Postgres pool
- `test/deps.test.ts` (4 tests): Postgres/Supabase wiring
- `test/e2e.local.test.ts` (4 tests): Local end-to-end with PGlite
- `test/auth/localKeys.test.ts` (2 tests): Local signing key file (replaced by AUTH_JWT_SECRET)
- `test/auth/supabaseAdmin.test.ts` (8 tests): Supabase admin API
- `test/db/migrate.test.ts` (14 tests): SQL migrations

## Added by the merge of develop's push work (#31), 2026-12-11

The push feature arrived built on Postgres. Its route tests were ported, not removed:
`test/application/devices.test.ts` runs the same 42 cases on the real app with in-memory adapters
(`test/helpers/memoryApp.ts`). The APNs sender tests moved to `test/infrastructure/ApnsSender.test.ts`.

Removed with the Postgres code (port in Phase 4, against DynamoDB Local, for `DynamoDeviceRepository`):

- `test/repo/devices.test.ts`: upsert creates and updates one record per install, keeps `createdAt`;
  a re-register by another user moves the record; the 20-device cap drops the least recently active and
  never the record being written; `remove` only deletes the owner's record, and with `ifToken` only while
  that token is still stored; `getPushTarget` is null for another user's install; account deletion removes
  the user's devices (and, on DynamoDB, the `INSTALL#` owner items) and nothing else.
- `test/routes/admin.test.ts` (export now includes devices), `test/db/migrate.test.ts` (`004_devices.sql`),
  `test/deps.test.ts` (push wiring): obsolete with the old app; the export case is covered by the list above
  for `DynamoExportService`.

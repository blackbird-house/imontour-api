// Prints a bearer token for local development, signed with the local HS256 secret
// (AUTH_JWT_SECRET) that the API accepts when APP_ENV=local.
//   npm run token [sub-uuid]
import { SignJWT } from 'jose'
import { UUID_RE } from '../src/uuid.js'

const DEV_SUB = '00000000-0000-4000-8000-000000000001'

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

const env = process.env
if (env.APP_ENV !== 'local') fail('npm run token only works with APP_ENV=local')
const iss = env.AUTH_ISSUER?.trim()
if (!iss) fail('AUTH_ISSUER is required')
const aud = env.AUTH_AUDIENCE?.trim()
if (!aud) fail('AUTH_AUDIENCE is required')
const secret = env.AUTH_JWT_SECRET?.trim()
if (!secret) fail('AUTH_JWT_SECRET is required')
const sub = process.argv[2] ?? DEV_SUB
if (!UUID_RE.test(sub)) fail('sub must be a UUID')

const token = await new SignJWT({})
  .setProtectedHeader({ alg: 'HS256' })
  .setSubject(sub)
  .setIssuer(iss)
  .setAudience(aud)
  .setIssuedAt()
  .setExpirationTime('12h')
  .sign(new TextEncoder().encode(secret))
console.log(token)

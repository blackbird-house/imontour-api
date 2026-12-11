/** Adapters for the AppleTokenRevoker port: Apple's REST API, and a no-op for runs without Apple keys. */

import { SignJWT, importPKCS8 } from 'jose'
import type { AppleTokenRevoker } from '../../application/ports/AppleTokenRevoker.js'

export class NoopAppleTokenRevoker implements AppleTokenRevoker {
  async revoke(_authorizationCode: string): Promise<void> {}
}

export type AppleRevokerConfig = {
  teamId: string
  keyId: string
  /** Contents of the .p8 file. Literal `\n` sequences are accepted. */
  privateKey: string
  clientId: string
}

const APPLE_ORIGIN = 'https://appleid.apple.com'
const TIMEOUT_MS = 5000

export class AppleIdTokenRevoker implements AppleTokenRevoker {
  private readonly pem: string
  constructor(
    private readonly config: AppleRevokerConfig,
    private readonly fetchFn = fetch,
  ) {
    this.pem = config.privateKey.replaceAll('\\n', '\n')
  }

  private async clientSecret(): Promise<string> {
    const key = await importPKCS8(this.pem, 'ES256')
    return new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: this.config.keyId })
      .setIssuer(this.config.teamId)
      .setSubject(this.config.clientId)
      .setAudience(APPLE_ORIGIN)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key)
  }

  private async post(path: string, form: Record<string, string>): Promise<Response> {
    return this.fetchFn(`${APPLE_ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  }

  async revoke(authorizationCode: string): Promise<void> {
    const secret = await this.clientSecret()
    const exchanged = await this.post('/auth/token', {
      client_id: this.config.clientId,
      client_secret: secret,
      code: authorizationCode,
      grant_type: 'authorization_code',
    })
    if (!exchanged.ok) throw new Error(`Apple token exchange failed with HTTP ${exchanged.status}`)
    const { refresh_token: refreshToken } = (await exchanged.json()) as { refresh_token?: string }
    if (!refreshToken) throw new Error('Apple token exchange returned no refresh token')
    const revoked = await this.post('/auth/revoke', {
      client_id: this.config.clientId,
      client_secret: secret,
      token: refreshToken,
      token_type_hint: 'refresh_token',
    })
    if (!revoked.ok) throw new Error(`Apple token revoke failed with HTTP ${revoked.status}`)
  }
}

# Native Sign in with Apple and Google through Cognito custom auth

Date: 2026-12-11. Status: draft, waiting for approval.

Related: [serverless migration plan](../plans/2026-12-11-serverless-sam-migration.md) (Phases 2 and 3), [backlog](../../backlog.md) items 2 and 3, README sections "Auth" and "Account deletion and Sign in with Apple".

## Why

The API moved from Supabase Auth to Amazon Cognito. The user pool exists in `template.yaml`, but it has no way to sign in with Apple or Google. Until it does, no real user can get a token and every authenticated route answers 401 (backlog 2, which gates the first TestFlight build).

## Decisions taken with the owner (2026-12-11)

1. **Native sign-in, not Cognito's hosted login page.** The app shows Apple's native sheet and Google's native iOS sheet. Cognito then issues our tokens through its custom authentication flow. Chosen for the native experience, and because the app keeps getting Apple's authorization code, which account deletion needs to revoke the Apple grant.
2. **Apple and Google only.** No email and password sign-up, so no passwords, verification emails or password reset.
3. **No account linking for now.** Signing in again with the same service always lands in the same account. Signing in with the other service creates a separate account. Linking (automatic or "connect Google to this account") can come later as its own change.

## Goals

- A user signs in on iOS with Sign in with Apple or Google and gets Cognito ID, access and refresh tokens from the existing user pool and app client.
- The same Apple or Google account always maps to the same Cognito user, on any device and after a reinstall.
- Nobody can create or sign in to the Cognito user of an Apple or Google account they don't control.
- The email reaches the API only when the provider says it is verified (the rule already in `JwtVerifier`).
- `DELETE /v1/me` deletes the Cognito user and revokes the Apple grant, then a new sign-in creates a new, empty account.
- Cost stays at $0: Cognito Lite (10,000 MAU free, social sign-ins included), Lambda inside its free tier, 14-day log retention.
- Everything in `template.yaml` and the repo; the one-time Apple and Google console steps are recorded in the "What can't be code" table.

## Non-goals

- Email and password sign-in, Cognito's hosted login page, passkeys.
- Linking an Apple and a Google account of the same person.
- Moving existing users: the app is pre-launch and Supabase held only test users.
- The iOS code. This repo documents the contract the app follows (README); the app team builds it.
- Android or web sign-in. The design leaves room (another allowed audience), but nothing is built or tested for them.

## Anti-goals

- A Cognito user that anyone can create, or sign in to, without a valid provider token for that exact account.
- Any Cognito email sent to users (verification codes, password resets).
- A user able to change their own email (or other attributes) through Cognito and have it reach the API as verified.
- The API in the sign-in path. Sign-in is between the app, Cognito and the trigger Lambda.

## Approaches considered

| | How | Trade-off |
|---|---|---|
| A. Cognito hosted login page | Apple and Google as federated providers on the pool; the app opens Cognito's login page in a browser sheet | Almost no code, but a web sheet instead of the native one, and only Cognito sees Apple's authorization code, so account deletion would need an extra native Apple prompt and an unverified revoke path |
| **B. Native sign-in + Cognito custom auth (chosen)** | The app signs in natively and hands the provider's ID token to Cognito; Lambda triggers verify it | Native UX, Apple code stays with the app, Cognito still issues and refreshes tokens; we own a small amount of token verification code |
| C. No Cognito, the API issues its own tokens | The API verifies the provider token and mints its own sessions | Most code and the riskiest part to own (refresh rotation, revocation); dropped |

## Design

### Sign-in flow (what the app does)

1. Sign in natively:
   - Apple: `ASAuthorizationAppleIDProvider` with scopes `email` (and `fullName` if the app wants it for its own UI; the name is not in Apple's ID token). Keep the `identityToken` and `authorizationCode`.
   - Google: GoogleSignIn iOS SDK; keep the `idToken`.
2. Read the provider's `sub` from the ID token (decoding only, no verification needed on the device) and form the Cognito username: `apple_<sub>` or `google_<sub>`.
3. Call Cognito `SignUp` with that username, a random password the app generates and throws away (Lite requires one; password sign-in is disabled, so it can never be used), `UserAttributes` `email` = the token's email (if any), and `ValidationData` `{ provider: "apple" | "google", token: <provider ID token> }`.
   - Success: the user is created and already confirmed.
   - `UsernameExistsException`: the user exists; carry on. This is the normal case for a returning user.
4. Call `InitiateAuth` with `AuthFlow: CUSTOM_AUTH`, `USERNAME`. Cognito returns a `CUSTOM_CHALLENGE` and a session.
5. Call `RespondToAuthChallenge` with `ANSWER` = the provider ID token and `ClientMetadata` `{ provider }`. Cognito returns the ID, access and refresh tokens.
6. Call the API with the **Cognito ID token** as `Authorization: Bearer`. The ID token carries `email` and `email_verified`; the access token does not, and on the Lite plan we cannot add them to it.
7. Refresh with `REFRESH_TOKEN_AUTH` as today. A refresh does not involve Apple or Google again.

Steps 3 to 5 use the same provider token, so the user sees one native sheet per sign-in.

### Lambda triggers

One function, `AuthTriggersFunction`, handles four Cognito triggers by `triggerSource`. *(Builder's call: one function means one log group and one place for the verification code; four small functions would also work.)*

- **Pre sign-up:** verify the token in `validationData` (rules below). Reject unless the token is valid and `<provider>_<token.sub>` equals the requested username. On success set `autoConfirmUser: true`, and `autoVerifyEmail: true` only when the token says the email is verified and the email attribute equals the token's email. Reject a sign-up that sends an email not equal to the token's.
- **Define auth challenge:** no password or SRP step. First round: issue `CUSTOM_CHALLENGE`. After one correct answer: `issueTokens: true`. After a wrong answer, or `userNotFound`: `failAuthentication: true`. One attempt per session.
- **Create auth challenge:** no secret to send; return an empty public parameter set. The proof is the provider token itself.
- **Verify auth challenge response:** verify the token in `challengeAnswer`; it must be valid and its `sub` must match the Cognito username's provider and subject.

### Provider token verification rules

Shared code, unit-tested with locally generated keys (the same approach as `test/auth/JwtVerifier.test.ts`), using `jose` (already a dependency):

| | Apple | Google |
|---|---|---|
| Keys | `https://appleid.apple.com/auth/keys` | `https://www.googleapis.com/oauth2/v3/certs` |
| `iss` | `https://appleid.apple.com` | `https://accounts.google.com` or `accounts.google.com` |
| `aud` | one of the stage's allowed Apple audiences (the app's bundle IDs) | one of the stage's allowed Google audiences (the iOS OAuth client IDs) |
| Algorithm | RS256 | RS256 |
| Age | `exp` in the future; `iat` at most 10 minutes ago | same |
| `email_verified` | boolean or the string `"true"` | boolean |

- The 10-minute `iat` limit narrows replay of a leaked token (Google ID tokens otherwise live an hour). Clock tolerance 60 s, like `JwtVerifier`.
- If a key set cannot be fetched, the trigger throws and Cognito fails the request; the app shows "try again". A token that fails any check is a rejection, never a crash.
- Keys are cached between invocations of a warm Lambda (`createRemoteJWKSet` does this).
- Nonce: not used in this version. A server-issued nonce would need the username before the native sheet, which the app does not know on a fresh install. The audience check, the 10-minute age limit and the token staying on the device are the protection. *(Revisit if a web client is added.)*
- **Single use (added 2026-12-11 after the commit security review, owner's decision):** the verify-challenge trigger, after a token passes every check, writes `pk=USEDTOKEN#<sha256 of the token's decoded signature bytes>` (not of the token text: jose accepts re-spelled signatures, such as flipped unused trailing bits or `==` padding, which a text hash would count as new tokens; found by the commit security review and fixed 2026-12-11), `sk=USED`, `expiresAt` = now + 15 minutes to the app's table with `attribute_not_exists(pk)`. A second sign-in with the same token is refused (`answerCorrect: false`). Pre sign-up does not record the token, because the app answers the challenge with the same one. If the write fails for another reason, the sign-in fails (closed). The table's TTL on `expiresAt` removes the records; the trigger function gets `dynamodb:PutItem` on the table and nothing else. Cost: one write per sign-in, inside the free provisioned capacity.

### User pool and app client changes (`template.yaml`)

Nothing is deployed on AWS yet, so the pool can be reshaped; some of these properties can only be set when a pool is created.

- Remove `UsernameAttributes: [email]`: usernames become `apple_<sub>` / `google_<sub>`. Keep `CaseSensitive: false`.
- `email` stays a standard attribute but is no longer `Required` (a sign-in must not fail if a provider ever omits it).
- Remove `AutoVerifiedAttributes` and the password-reset recovery by email (recovery: admin only), so Cognito never emails a user.
- Drop `UserAttributeUpdateSettings` (`AttributesRequireVerificationBeforeUpdate` needs auto-verified attributes, which go away). The next point already stops users from changing their email.
- App client `WriteAttributes: [email]`, never `email_verified`; `ReadAttributes` includes `email` and `email_verified`. *(Corrected in the final review, 2026-12-11: Cognito checks `SignUp`'s attributes against `WriteAttributes`, so without `email` the app could not send it at sign-up and no email would reach the API. The pre sign-up trigger requires it to equal the token's email; a later change through Cognito leaves it unverified, and the API drops unverified emails, so the anti-goal still holds.)*
- App client `ExplicitAuthFlows`: `ALLOW_CUSTOM_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH` only (drop `ALLOW_USER_SRP_AUTH`).
- Keep the token lifetimes, `PreventUserExistenceErrors`, `EnableTokenRevocation` and the API authorizer as they are. The authorizer's audience (the app client ID) matches the ID token's `aud`.
- `LambdaConfig` on the pool points the four triggers at `AuthTriggersFunction`, plus an `AWS::Lambda::Permission` for `cognito-idp.amazonaws.com` scoped to the pool.
- `AuthTriggersFunction`: same runtime and architecture as the other functions, a 5-second timeout (Cognito waits at most 5 seconds for a trigger), no IAM permissions beyond its log group (14-day retention), environment variables `APPLE_AUDIENCES` and `GOOGLE_AUDIENCES`.
- New template parameters `AppleAudiences` and `GoogleAudiences` (comma-separated), set per environment in `samconfig.toml`. *(Builder's call: these are bundle IDs and OAuth client IDs, not secrets, so they live in the repo, not SSM.)* The template must still deploy with an empty Google list before the Google client exists; an empty list rejects every Google token.

### Account deletion

`DELETE /v1/me` keeps its contract.

1. The API deletes the user's data (unchanged).
2. A new `CognitoIdentityProviderAdmin` adapter implements the existing `IdentityProviderAdmin` port: it finds the Cognito user whose `sub` is the identity's subject (`ListUsers` with a `sub` filter, which does not count as monthly activity, unlike `AdminGetUser`) and calls `AdminDeleteUser`. Best effort and logged, like today. The users function gets `cognito-idp:ListUsers` and `cognito-idp:AdminDeleteUser` on this pool only.
3. Apple revocation is unchanged: the app sends a fresh `X-Apple-Authorization-Code` and `AppleTokenRevoker` revokes it.

Next sign-in with the same Apple or Google account: `SignUp` succeeds again, Cognito issues a new `sub`, and the API provisions a new, empty user, as Apple requires.

### What stays the same

- `JwtVerifier`, the identity mapping (`IDENTITY#<issuer>#<subject>`), the API authorizer, `openapi.yaml` and the error envelope. The token's issuer is still the user pool; the subject is the Cognito user's `sub`.
- `npm run token` for local tests.

### Docs to update in the same change

- README "Auth": replace "Sign in providers" with the sign-in contract above (steps 1 to 7) for the iOS team, the allowed-audience parameters, and the one-time console steps.
- `docs/backlog.md` item 2: what is done and what the owner still has to do; add the linking follow-up as a new row.
- The "What can't be code" table in the Terraform plan: Apple (enable Sign in with Apple on each app ID) and Google (create the iOS OAuth client per environment).
- `docs/ios-account-answers.md`: a short note that items 1 and 3 now refer to Cognito.

## One-time setup outside the repo (owner)

- Apple Developer: enable Sign in with Apple on the app ID of each environment's bundle ID. The `.p8` key for revocation is already planned (`/imontour/<stage>/apple/*` in SSM).
- Google Cloud: create an OAuth client of type iOS for each bundle ID; its client ID goes into `GoogleAudiences` for that environment.

## Testing

- Unit tests for the verification rules: valid Apple and Google tokens; wrong issuer, audience or algorithm; expired; older than 10 minutes; unknown key; `email_verified` false, true and `"true"`; subject not matching the username.
- Unit tests for each trigger: the event in, the decision out (auto-confirm, auto-verify, reject; challenge issued, tokens issued, failure).
- Unit test for `CognitoIdentityProviderAdmin` with a mocked Cognito client.
- `cfn-lint` / `sam validate` on the template.
- Manual, on dev after deploy: sign in with Apple and with Google from a device or simulator, call `GET /v1/me`, delete the account, sign in again and get a new user id, and confirm the app disappears from Settings > Apple Account > Sign in with Apple.

## Left to the builder

- Function and file names under `src/` (follow the layers in the migration plan, Phase 3.7).
- How the trigger reads the provider (username prefix or `ClientMetadata`); the username prefix must win if they disagree.
- Exact error messages returned to Cognito (they reach the app; keep them generic).
- Whether `CognitoIdentityProviderAdmin` lands with this change or with Phase 3 of the migration plan, as long as account deletion works before App Store submission.

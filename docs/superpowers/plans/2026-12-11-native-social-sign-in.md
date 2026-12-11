# Native Sign in with Apple and Google Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the iOS app sign in natively with Apple or Google and get Cognito tokens, through Cognito's custom auth flow and four Lambda triggers.

**Architecture:** A provider-token verifier (Apple and Google ID tokens, `jose`) is shared by one Lambda, `AuthTriggersFunction`, which handles the Cognito pre sign-up, define, create and verify auth challenge triggers. `template.yaml` reshapes the user pool (provider-based usernames, no passwords or Cognito emails) and wires the triggers. A Cognito adapter for the existing `IdentityProviderAdmin` port deletes the Cognito user on account deletion.

**Tech Stack:** TypeScript (ESM, Node 22), `jose` 6, vitest 5, AWS SAM (`template.yaml`, esbuild), `@aws-sdk/client-cognito-identity-provider` v3.

**Spec:** `docs/superpowers/specs/2026-12-11-native-social-sign-in-design.md` (approved 2026-12-11).

## Global Constraints

- **No commits, pushes or PRs** unless the owner asks (owner rule). Each task ends with the checks passing and the files left unstaged.
- Usernames are exactly `apple_<sub>` or `google_<sub>`, where `<sub>` is the provider token's `sub`.
- Apple: keys `https://appleid.apple.com/auth/keys`, `iss` `https://appleid.apple.com`. Google: keys `https://www.googleapis.com/oauth2/v3/certs`, `iss` `https://accounts.google.com` or `accounts.google.com`. Algorithm RS256 only.
- `exp` must be in the future; `iat` at most 10 minutes (600 s) ago; clock tolerance 60 s.
- `email_verified` counts as verified when it is `true` or the string `"true"`.
- Allowed audiences come from env vars `APPLE_AUDIENCES` and `GOOGLE_AUDIENCES` (comma-separated; empty means every token of that provider is rejected).
- Errors returned to Cognito are generic: `Sign-in failed` (never which check failed). Log the reason, never the token.
- Cost $0: log groups 14-day retention, no new paid resources.
- Update README and docs in the same change as code (owner rule).

## Review Focus

1. A token whose `sub` doesn't match the username (someone trying another person's username): sign-up and sign-in both reject. Tests in Tasks 2 and 3.
2. A sign-up whose `email` attribute differs from the token's email: rejected, so an unverified address can't be planted. Test in Task 3.
3. A Google token issued for another app (wrong `aud`) or an Apple token sent as `provider: google`: rejected; the username prefix decides the provider. Tests in Tasks 2 and 3.
4. Apple or Google key endpoint down: the trigger throws a generic error (Cognito fails the request), the Lambda does not crash on later calls. Test in Task 2.
5. Validation data or challenge answer missing, empty or not a JWT: rejected, no exception other than the generic one. Test in Task 3.

---

### Task 1: Provider token verifier

**Files:**
- Create: `src/auth/ProviderTokenVerifier.ts`
- Test: `test/auth/ProviderTokenVerifier.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Provider = 'apple' | 'google'
  export type ProviderIdentity = { provider: Provider; subject: string; email?: string; emailVerified: boolean }
  export type ProviderTokenConfig = {
    appleAudiences: string[]
    googleAudiences: string[]
    now?: () => number               // ms, for tests; default Date.now
    keys?: Partial<Record<Provider, JWTVerifyGetKey>>  // for tests; default remote JWKS
  }
  export class ProviderTokenRejected extends Error {}       // bad token
  export class ProviderKeysUnavailable extends Error {}     // JWKS fetch failed
  export class ProviderTokenVerifier {
    constructor(config: ProviderTokenConfig)
    verify(provider: Provider, token: string): Promise<ProviderIdentity>
  }
  export function usernameFor(provider: Provider, subject: string): string   // `${provider}_${subject}`
  export function parseUsername(username: string): { provider: Provider; subject: string } | null
  ```

- [ ] **Step 1: Write the failing tests** in `test/auth/ProviderTokenVerifier.test.ts`. Generate an RS256 key pair with `generateKeyPair('RS256')`, pass `keys: { apple: async () => publicKey, google: async () => publicKey }`, sign tokens with `SignJWT`. Cases:
  - `verify('apple', token)` with `iss` `https://appleid.apple.com`, `aud` in `appleAudiences`, `sub` `001234.abc`, `email` + `email_verified: "true"` → `{ provider: 'apple', subject: '001234.abc', email, emailVerified: true }`.
  - Google with `iss` `accounts.google.com` and with `https://accounts.google.com` both pass; `email_verified: false` → `emailVerified: false` and email still returned.
  - Each rejects with `ProviderTokenRejected`: wrong `iss`; `aud` not in the list; empty audience list; expired; `iat` 11 minutes ago; HS256-signed token; Apple token passed to `verify('google', …)`; empty string; `"not.a.jwt"`; `sub` longer than 255.
  - A key function that throws a network error → `ProviderKeysUnavailable`.
  - `usernameFor('apple', 'x')` is `apple_x`; `parseUsername('google_123')` is `{ provider: 'google', subject: '123' }`; `parseUsername('facebook_1')`, `parseUsername('apple_')` and `parseUsername('a@b.c')` are `null`.

- [ ] **Step 2: Run** `npx vitest run test/auth/ProviderTokenVerifier.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement** `src/auth/ProviderTokenVerifier.ts`. Use `jwtVerify` with `issuer`, `audience`, `algorithms: ['RS256']`, `clockTolerance: 60`, `maxTokenAge: '10m'`, `requiredClaims: ['exp', 'iat', 'sub']`; default keys from `createRemoteJWKSet` built once per instance. Map JWKS fetch failures to `ProviderKeysUnavailable` the same way `isKeyFetchFailure` in `src/auth/JwtVerifier.ts` does (reuse it by exporting it from there rather than copying), every other error to `ProviderTokenRejected`.

- [ ] **Step 4: Run** `npx vitest run test/auth/ProviderTokenVerifier.test.ts && npm run build && npm run lint`. Expected: all pass.

### Task 2: Cognito auth triggers

**Files:**
- Create: `src/handlers/authTriggers.ts`
- Test: `test/handlers/authTriggers.test.ts`

**Interfaces:**
- Consumes: Task 1's `ProviderTokenVerifier`, `parseUsername`, `ProviderTokenRejected`, `ProviderKeysUnavailable`.
- Produces:
  ```ts
  export function createHandler(verifier: ProviderTokenVerifier): (event: CognitoTriggerEvent) => Promise<CognitoTriggerEvent>
  export const handler   // createHandler with a verifier built from APPLE_AUDIENCES / GOOGLE_AUDIENCES at cold start
  ```
  `CognitoTriggerEvent` is a local type covering only the fields used: `triggerSource`, `userName`, `request` (`userAttributes`, `validationData`, `clientMetadata`, `session`, `challengeAnswer`, `userNotFound`), `response`. No `@types/aws-lambda` dependency.

Behaviour per `triggerSource`:
- `PreSignUp_SignUp`: provider comes from `parseUsername(userName)` (null → reject). Token from `validationData.token`. Verify; reject unless `subject` equals the username's subject. If `userAttributes.email` is present it must equal the token's email (case-insensitive), else reject. Set `response.autoConfirmUser = true`; `response.autoVerifyEmail = true` only when `emailVerified` and the email attribute is present. Any other `PreSignUp_*` source (admin create, external provider) → reject.
- `DefineAuthChallenge_Authentication`: `userNotFound` → `failAuthentication: true, issueTokens: false`. Empty session → `challengeName: 'CUSTOM_CHALLENGE'`, neither flag. Exactly one entry, `CUSTOM_CHALLENGE` with `challengeResult: true` → `issueTokens: true`. Anything else → `failAuthentication: true`.
- `CreateAuthChallenge_Authentication`: `publicChallengeParameters = {}`, `privateChallengeParameters = {}`, `challengeMetadata = 'PROVIDER_TOKEN'`.
- `VerifyAuthChallengeResponse_Authentication`: verify `challengeAnswer` with the provider from the username; `answerCorrect = subject matches`. A rejected token → `answerCorrect: false` (no throw).
- Rejections throw `new Error('Sign-in failed')`. `ProviderKeysUnavailable` also throws `Error('Sign-in failed')` after logging `provider keys unavailable`. Unknown `triggerSource` → return the event unchanged.

- [ ] **Step 1: Write the failing tests** in `test/handlers/authTriggers.test.ts`, using a real `ProviderTokenVerifier` with test keys (as in Task 1). One `describe` per trigger:
  - Pre sign-up: valid Apple token for `apple_<sub>` with matching verified email → `autoConfirmUser` and `autoVerifyEmail` true; unverified email → `autoVerifyEmail` false; no email attribute → confirmed, `autoVerifyEmail` false; username `apple_other` → rejects `Sign-in failed`; email attribute `x@evil.test` ≠ token email → rejects; Google token under an `apple_` username → rejects; missing `validationData` → rejects; `PreSignUp_AdminCreateUser` → rejects; key function throwing → rejects `Sign-in failed`.
  - Define: the four session cases above.
  - Create: the three response fields.
  - Verify: correct token → `answerCorrect: true`; other subject's token → false; `"garbage"` → false; expired → false.
  - Handler-level: after a keys-unavailable failure, the next valid call succeeds.

- [ ] **Step 2: Run** `npx vitest run test/handlers/authTriggers.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement** `src/handlers/authTriggers.ts`. `handler` parses the two env vars with `split(',').map(s => s.trim()).filter(Boolean)`. Log with `console.warn` a short reason (`pre sign-up rejected: subject mismatch`), never the token or email.

- [ ] **Step 4: Run** `npx vitest run test/handlers && npm run build && npm run lint`. Expected: all pass.

### Task 3: Cognito identity admin adapter

**Files:**
- Create: `src/auth/CognitoIdentityProviderAdmin.ts`
- Test: `test/auth/CognitoIdentityProviderAdmin.test.ts`
- Modify: `package.json` (add `@aws-sdk/client-cognito-identity-provider` to `dependencies`, same major as the other `@aws-sdk` packages)
- Modify: `bootstrap.yaml` (`FunctionBoundary`: new statement `Sid: AppUserPools`, actions `cognito-idp:ListUsers`, `cognito-idp:AdminDeleteUser`, resource `arn:${AWS::Partition}:cognito-idp:${AWS::Region}:${AWS::AccountId}:userpool/*`; update the boundary's comment)
- Modify: `docs/superpowers/plans/2026-12-11-serverless-sam-migration.md` (3.10: the composition root wires `CognitoIdentityProviderAdmin` with `USER_POOL_ID`)

**Interfaces:**
- Consumes: `IdentityProviderAdmin`, `Identity` (existing).
- Produces:
  ```ts
  export class CognitoIdentityProviderAdmin implements IdentityProviderAdmin {
    constructor(config: { userPoolId: string }, client?: CognitoIdentityProviderClient)
    deleteIdentity(identity: Identity): Promise<void>
  }
  ```

- [ ] **Step 1: Write the failing tests** with a fake client whose `send` records commands:
  - `deleteIdentity({ issuer, subject: 'abc' })` sends `ListUsersCommand` with `UserPoolId` and `Filter: 'sub = "abc"'`, `Limit: 1`, then `AdminDeleteUserCommand` with the found `Username`.
  - No user found → resolves without deleting.
  - `issuer` not equal to `https://cognito-idp.<region>.amazonaws.com/<userPoolId>` → resolves without any call (an identity from another issuer is not ours).
  - A subject containing `"` → no call (never builds a filter from it).
  - `AdminDeleteUser` throwing `UserNotFoundException` → resolves.

- [ ] **Step 2: Run** `npx vitest run test/auth/CognitoIdentityProviderAdmin.test.ts`. Expected: FAIL.

- [ ] **Step 3: Install and implement.** `npm install @aws-sdk/client-cognito-identity-provider`. Region comes from the pool id prefix (`eu-north-1_xxx`). Other errors propagate (the caller already logs and swallows them).

- [ ] **Step 4: Run** `npx vitest run test/auth && npm run build && npm run lint`. Expected: all pass.

### Task 4: Template, parameters and docs

**Files:**
- Modify: `template.yaml`
- Modify: `samconfig.toml`
- Modify: `README.md` ("Auth" section), `docs/backlog.md`, `docs/superpowers/plans/2026-12-11-aws-terraform-migration.md` ("What can't be code"), `docs/ios-account-answers.md`
- Test: `test/template.test.ts` (new; parses `template.yaml` with the `yaml` devDependency and a schema that accepts CloudFormation tags such as `!Ref`, `!Sub`, `!GetAtt`, `!If`, `!FindInMap`)

**Template changes** (all from the spec, section "User pool and app client changes"):
- Parameters `AppleAudiences` and `GoogleAudiences`, `Type: String`, `Default: ''`.
- `UserPool`: remove `UsernameAttributes`, `AutoVerifiedAttributes`, `UserAttributeUpdateSettings`; `email` schema `Required: false`; `AccountRecoverySetting` → `admin_only` priority 1; `LambdaConfig` with `PreSignUp`, `DefineAuthChallenge`, `CreateAuthChallenge`, `VerifyAuthChallengeResponse` all `!GetAtt AuthTriggersFunction.Arn`; replace the Apple TODO comment with one line pointing at the spec.
- `UserPoolClient`: `ExplicitAuthFlows: [ALLOW_CUSTOM_AUTH, ALLOW_REFRESH_TOKEN_AUTH]`; `ReadAttributes: [email, email_verified]`; `WriteAttributes` the smallest list Cognito accepts that excludes `email` (try `[]`; if `sam deploy` rejects it, `[name]`) and note which in a comment.
- `AuthTriggersFunction` (esbuild metadata like the others, entry `src/handlers/authTriggers.ts`, handler `src/handlers/authTriggers.handler`), `Timeout: 5`, env `APPLE_AUDIENCES: !Ref AppleAudiences`, `GOOGLE_AUDIENCES: !Ref GoogleAudiences`, no `Policies`, its own `AuthTriggersLogs` group (14 days, same pattern as `UsersLogs`).
- `AuthTriggersPermission`: `AWS::Lambda::Permission`, `lambda:InvokeFunction`, principal `cognito-idp.amazonaws.com`, `SourceArn: !GetAtt UserPool.Arn`.
- `UsersFunction`: env `USER_POOL_ID: !Ref UserPool`; policy statement `cognito-idp:ListUsers` and `cognito-idp:AdminDeleteUser` on `!GetAtt UserPool.Arn`.
- `samconfig.toml`: each env's `parameter_overrides` gets `AppleAudiences=""` and `GoogleAudiences=""` placeholders with a comment saying the owner fills in bundle IDs and Google iOS client IDs.

- [ ] **Step 1: Write the failing test** `test/template.test.ts`:
  - `UserPool.Properties` has no `UsernameAttributes`, no `AutoVerifiedAttributes`; `LambdaConfig` has the four triggers.
  - `UserPoolClient.Properties.ExplicitAuthFlows` equals `['ALLOW_CUSTOM_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH']` and `WriteAttributes` doesn't contain `email`.
  - `AuthTriggersFunction` exists with `Timeout: 5` and no `Policies`; `AuthTriggersPermission.Properties.Principal` is `cognito-idp.amazonaws.com`.

- [ ] **Step 2: Run** `npx vitest run test/template.test.ts`. Expected: FAIL.

- [ ] **Step 3: Edit `template.yaml` and `samconfig.toml`** as listed.

- [ ] **Step 4: Run** `npx vitest run test/template.test.ts && sam validate --lint --profile imontour-dev`. Expected: test passes, `sam validate` reports the template valid.

- [ ] **Step 5: Docs.**
  - README "Auth": replace "Sign in providers" with "Sign in with Apple and Google": the app's seven steps from the spec, the `AppleAudiences`/`GoogleAudiences` parameters, that the app sends the Cognito **ID token**, and the one-time console steps. Mention `USER_POOL_ID` where env vars are listed, and change "a no-op today" under `DELETE /v1/me` to the Cognito adapter.
  - `docs/backlog.md` row 2: Apple and Google native sign-in built; to finish: fill the audiences, deploy, run the manual check. New row: "Link an Apple and a Google account of the same person" (decided 2026-12-11: not in v1).
  - Terraform plan "What can't be code": add "Enabling Sign in with Apple on each app ID; creating the Google iOS OAuth clients" (Apple Developer, Google Cloud; issued by them).
  - `docs/ios-account-answers.md`: one line under the update note that items 1 and 3 now use Cognito native sign-in (link the spec).

- [ ] **Step 6: Run the full suite** `npm test && npm run build && npm run lint && npm run format:check`. Expected: all pass.

### After the tasks (owner, needs AWS access)

Not part of the code review; listed so nothing is forgotten:
1. Redeploy `bootstrap.yaml` in each project (boundary change from Task 3), then fill `AppleAudiences`/`GoogleAudiences` and `sam deploy --config-env dev`.
2. Manual check on dev from the spec's "Testing" section: sign in with Apple and Google, `GET /v1/me`, delete, sign in again → new user id, app gone from Settings > Apple Account > Sign in with Apple. Deletion depends on Phase 3 wiring the adapter.

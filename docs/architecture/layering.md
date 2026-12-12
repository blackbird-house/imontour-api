# Layering

Pragmatic hexagonal architecture (ports and adapters). Dependencies point inward only, with no cycles. Every task and PR names the layer of each module it touches. The design is Phase 3 of the [serverless migration plan](../superpowers/plans/2026-12-11-serverless-sam-migration.md).

## Layers, inside out

| Layer | Path | Holds | May import |
|---|---|---|---|
| Domain | `src/domain/` | entities, rules and domain errors: `trips/Trip.ts` (document limits, the revision rule, `summarize`), `trips/errors.ts`, `users/`, `devices/`, `shared/errors.ts` | `domain` only. No I/O, no Zod, no HTTP or DynamoDB terms |
| Application | `src/application/` | use cases per area (`trips/`, `users/`, `admin/`), the driven ports they need (repositories next to their area; shared ones in `ports/`: `Clock`, `IdGenerator`, `IdentityVerifier`, `IdentityProviderAdmin`, `AppleTokenRevoker`, `HealthCheck`, `RemoteConfigSource`, `PushSender`, `UsedTokenStore`, `SecretSource`), `shared/Page.ts` (opaque cursor) | `domain`. No framework (`@aws-sdk/*`, `jose`, `zod`) |
| Adapters | `src/adapters/` | `http/` (Lambda HTTP kit and the route tables in `http/routes/`, driving), `dynamo/` (repositories, the reminder ledger, export reader, health check, cursor encoding), `auth/` (JWT, Apple, Cognito, provider tokens), `config/` (the bundled remote config), `push/` (APNs), `ssm/` (secrets), `system/` (clock, ids, reminder ids, the tick's capacity pacer) | `application`, `domain` and their framework |
| Adapters: HTTP contract | `src/adapters/http/contract/` | Zod request and response shapes for the HTTP edge (`trip.ts`, `user.ts`, `device.ts`) and the OpenAPI operations (`operations.ts`, `@asteasolutions/zod-to-openapi`) that `openapi.yaml` is generated from | `domain` (for shared constants) and `zod` |
| Composition root | `src/handlers/` | `container.ts` builds every adapter and use case, once per cold start; `trips.ts`, `users.ts`, `system.ts`, `admin.ts` (and `authTriggers.ts`) are the Lambda entry points, one line each | everything |

Top-level files in `src/` (`env.ts`, `openapi.ts`, `collection.ts`, `bruno.ts`, `legalPages.ts`, `uuid.ts`) are tooling and config used by scripts and the app.

## Rules

- A use case is one class with `execute(input)`, built by its area's factory (`createTripUseCases`, `createUserUseCases`). The HTTP adapters call use cases, never repositories, except where noted below.
- Business rules live in the domain or a use case, never in an adapter. An adapter may keep a guard that repeats a rule for a race (the conditional write on the trip revision) as long as it throws the same domain error.
- Ports are interfaces in `application`; adapters implement them. Driven ports used by one area sit in that area (`application/trips/TripRepository.ts`); ones shared across areas sit in `application/ports/`.
- Errors are domain or application errors (`NotFoundError`, `StaleRevisionError`, `RevisionRequiredError`, `InvalidTripError`, `InvalidCursorError`, `UnauthorizedError`, ...). Only the HTTP adapters know status codes (`adapters/http/errors.ts`).
- No HTTP or storage terms inward: use cases take `expectedRevision` (not `If-Match`), return an opaque cursor string (its DynamoDB encoding is `adapters/dynamo/cursor.ts`), and `RemoteConfigSource` returns a `version` (the HTTP adapter turns it into an `ETag`).
- Use cases and the DynamoDB repositories get time and ids from the `Clock` and `IdGenerator` ports (plan 3.9), so tests can fix them (`test/helpers/fakePorts.ts`).
- Only the composition root constructs concrete adapters. Tests build them directly or through `test/helpers/`.
- AWS SDK types stay in `adapters/dynamo`, `adapters/auth` and `adapters/ssm` (and the composition root, which hands clients in). Adapters that only some functions use load their SDK on first use (`await import(...)`), so the other functions do not pay for it at cold start.

## The architecture test

`test/architecture.test.ts` reads every import in `src/` (static, `export ... from` and dynamic `import()`) and fails, naming the file and the import, when the rules above are broken: `domain` imports outside `domain`; `application` imports `adapters`, `handlers` or a framework (`@aws-sdk/*`, `jose`, `zod`, `hono`, `@asteasolutions/*`); `adapters` import `handlers`; the HTTP contract imports more than `domain`, `zod` and `@asteasolutions/*`; the AWS SDK is imported outside `adapters/dynamo`, `adapters/auth`, `adapters/ssm` and `handlers`. The checker (`test/helpers/importRules.ts`) is itself tested on synthetic import lists. It runs with `npm test`.

## Known gaps

- The device routes still call `DeviceRepository` and `PushSender` directly (no device use cases yet). Devices stay wired (push stage 1 is in use); moving them behind use cases is open.
- The health and config routes call their ports directly; they have no rules to put in a use case.

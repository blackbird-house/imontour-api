# Layering

Pragmatic hexagonal architecture (ports and adapters). Dependencies point inward only, with no cycles. Every task and PR names the layer of each module it touches. The design is Phase 3 of the [serverless migration plan](../superpowers/plans/2026-12-11-serverless-sam-migration.md).

## Layers, inside out

| Layer | Path | Holds | May import |
|---|---|---|---|
| Domain | `src/domain/` | entities, rules and domain errors: `trips/Trip.ts` (document limits, the revision rule, `summarize`), `trips/errors.ts`, `users/`, `devices/`, `shared/errors.ts` | `domain` only. No I/O, no Zod, no HTTP or DynamoDB terms |
| Application | `src/application/` | use cases per area (`trips/`, `users/`, `admin/`), the driven ports they need (repositories next to their area; shared ones in `ports/`: `Clock`, `IdGenerator`, `IdentityVerifier`, `IdentityProviderAdmin`, `AppleTokenRevoker`, `HealthCheck`, `RemoteConfigSource`, `PushSender`, `UsedTokenStore`), `shared/Page.ts` (opaque cursor) | `domain`. No framework (`@aws-sdk/*`, `jose`, `zod`, `hono`) |
| Adapters | `src/adapters/` | `http/` (Lambda HTTP kit, driving), `hono/` (the Hono app, driving, temporary), `dynamo/` (repositories, export reader, health check, cursor encoding), `auth/` (JWT, Apple, Cognito, provider tokens), `config/`, `push/` (APNs), `system/` (clock, ids) | `application`, `domain`, `schemas` and their framework |
| Adapters: HTTP contract | `src/schemas/` | Zod request and response shapes for the HTTP edge, part of the HTTP adapters' contract (with `adapters/hono/contract/`). Moves to `adapters/http/contract/` in serverless/4.6 | `domain` (for shared constants) and `zod` |
| Composition root | `api/` and `src/handlers/` | Lambda entry points: build the adapters and use cases once per cold start | everything |

Top-level files in `src/` (`env.ts`, `openapi.ts`, `collection.ts`, `bruno.ts`, `legalPages.ts`, `uuid.ts`) are tooling and config used by scripts and the app.

## Rules

- A use case is one class with `execute(input)`, built by its area's factory (`createTripUseCases`, `createUserUseCases`). The HTTP adapters call use cases, never repositories, except where noted below.
- Business rules live in the domain or a use case, never in an adapter. An adapter may keep a guard that repeats a rule for a race (the conditional write on the trip revision) as long as it throws the same domain error.
- Ports are interfaces in `application`; adapters implement them. Driven ports used by one area sit in that area (`application/trips/TripRepository.ts`); ones shared across areas sit in `application/ports/`.
- Errors are domain or application errors (`NotFoundError`, `StaleRevisionError`, `RevisionRequiredError`, `InvalidTripError`, `InvalidCursorError`, `UnauthorizedError`, ...). Only the HTTP adapters know status codes (`adapters/http/errors.ts`, and `adapters/hono/http/errors.ts` until Hono goes).
- No HTTP or storage terms inward: use cases take `expectedRevision` (not `If-Match`), return an opaque cursor string (its DynamoDB encoding is `adapters/dynamo/cursor.ts`), and `RemoteConfigSource` returns a `version` (the HTTP adapter turns it into an `ETag`).
- Use cases and the DynamoDB repositories get time and ids from the `Clock` and `IdGenerator` ports (plan 3.9), so tests can fix them (`test/helpers/fakePorts.ts`).
- Only the composition root constructs concrete adapters. Tests build them directly or through `test/helpers/`.
- AWS SDK types stay in `adapters/dynamo` and `adapters/auth`.

## Known gaps (serverless/4.6 and later)

- `src/adapters/hono/` is the running HTTP layer until the Lambda handlers replace it (serverless/4.6). `src/schemas/` sits outside `src/adapters/` for now but belongs to the HTTP adapters; it moves to `adapters/http/contract/` then.
- The device routes still call `DeviceRepository` and `PushSender` directly (no device use cases yet): whether devices stay wired is a decision for plan item 3.10.
- The health and config routes call their ports directly; they have no rules to put in a use case.
- `api/*.ts` duplicate the wiring; one container (`src/handlers/container.ts`) replaces them in 3.10.
- There is no check yet. The architecture test (plan item 3.11, serverless/4.7) will enforce the import rules above.

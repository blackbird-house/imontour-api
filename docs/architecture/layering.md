# Layering

Dependencies point downward only, with no cycles. Every task and PR names the layer of each module it touches.

## Layers today (on `develop`), top to bottom

| Layer | Path | May import |
|---|---|---|
| Composition root | `api/` (Lambda entry points) | everything below; the only place concrete adapters are built |
| Application | `src/application/` (HTTP app, routes, middleware, contract) | `auth`, `domain`, `schemas` |
| Adapters | `src/infrastructure/` (DynamoDB, APNs), `src/auth/` (JWT, Apple, Cognito) | `domain` |
| Schemas | `src/schemas/` (zod request and response shapes) | nothing in `src` above it |
| Domain | `src/domain/` (entities, rules, ports) | `domain` only |

Top-level files in `src/` (`env.ts`, `openapi.ts`, `collection.ts`, `bruno.ts`, `legalPages.ts`, `uuid.ts`) are tooling and config used by scripts and the app.

## Rules

- Ports (interfaces) live in `domain` below their consumers. `infrastructure` and `auth` implement them.
- Only the composition root constructs concrete adapters. Tests build them through `test/helpers/`.
- AWS SDK types stay in `infrastructure` and `auth`.

## Open questions

- Phase 3 of the serverless migration restructures the code into domain / application (use cases and ports) / adapters / handlers. This file must be rewritten in that change.
- There is no check script yet. The plan is `scripts/check-layering.sh` (or an ESLint import rule) added to the merge gate.
- On the `native-social-sign-in` epic, `infrastructure` imports from `auth`, adapter to adapter. Decide whether that is allowed, or move the shared port into `domain`.

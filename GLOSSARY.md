# Glossary

The shared language of this project, used in code, tests, docs and commit messages. Definitions only, no implementation details. Settle an ambiguous or missing term with the user and add it here in the same change.

| Term              | Meaning                                                                                                                                              |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trip              | A user's planned journey: an optional name and an ordered list of destinations. Owned by one user.                                                   |
| Destination       | A place within a trip, with its timing and a palette color.                                                                                          |
| Revision          | A trip's version number. It goes up by one on every change and is sent as the `ETag`. A replace must name the current revision (`If-Match`).         |
| User              | A person with an Imontour account, created by their first authenticated request.                                                                     |
| Identity          | A sign-in provider account (Apple or Google) linked to one user. A user may have several.                                                            |
| Device            | One app installation registered for push notifications, keyed by its install id.                                                                     |
| Install id        | The app-generated id of one installation on one device, stable until the app is deleted.                                                             |
| Expected revision | The revision a client last read and now writes over (sent as `If-Match`). A write whose expected revision is not the stored one is refused as stale. |
| Use case          | One thing the API does for a caller (create a trip, delete an account), in `src/application/<area>/`. It applies the rules and calls ports.          |
| Port              | An interface a use case needs from the outside world (storage, the clock, the identity provider), in `src/application`.                              |
| Adapter           | Code that connects a port or a use case to a technology: HTTP, DynamoDB, Cognito, APNs. In `src/adapters/`.                                          |
| Route table       | A function's routes, keyed by API Gateway route key (`GET /v1/trips/{id}`), each mapped to its handler code. In `src/adapters/http/routes/`.         |
| Composition root  | The one place that builds the concrete adapters and use cases for each Lambda function, once per cold start: `src/handlers/container.ts`.            |
| Epic              | A large piece of work: one `epic/<tag>` branch plus one Task Master tag holding its tasks.                                                           |

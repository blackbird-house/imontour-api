# Glossary

The shared language of this project, used in code, tests, docs and commit messages. Definitions only, no implementation details. Settle an ambiguous or missing term with the user and add it here in the same change.

| Term              | Meaning                                                                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trip              | A user's planned journey: an optional name and an ordered list of destinations. Owned by one user.                                                                                     |
| Destination       | A place within a trip, with its timing and a palette color.                                                                                                                            |
| Revision          | A trip's version number. It goes up by one on every change and is sent as the `ETag`. A replace must name the current revision (`If-Match`).                                           |
| User              | A person with an Imontour account, created by their first authenticated request.                                                                                                       |
| Identity          | A sign-in provider account (Apple or Google) linked to one user. A user may have several.                                                                                              |
| Device            | One app installation registered for push notifications, keyed by its install id.                                                                                                       |
| Install id        | The app-generated id of one installation on one device, stable until the app is deleted.                                                                                               |
| Tick              | The scheduled run of the push function every 15 minutes that reschedules marked users, sends due reminders and continues announcements.                                                |
| Reminder ledger   | One row per reminder the server owes a device (device, trip, destination, kind, date), with its state, so each is sent at most once and an edited trip replaces its pending reminders. |
| Due pointer       | An index item that lists a pending reminder under the hour it is due, so the tick reads only what is due.                                                                              |
| Reschedule mark   | A note that a user's trips or devices changed, so the next tick recomputes that user's reminders.                                                                                      |
| Announcement      | A message the team sends to every device that opted in, optionally filtered; never carries trip content.                                                                               |
| Expected revision | The revision a client last read and now writes over (sent as `If-Match`). A write whose expected revision is not the stored one is refused as stale.                                   |
| Use case          | One thing the API does for a caller (create a trip, delete an account), in `src/application/<area>/`. It applies the rules and calls ports.                                            |
| Port              | An interface a use case needs from the outside world (storage, the clock, the identity provider), in `src/application`.                                                                |
| Adapter           | Code that connects a port or a use case to a technology: HTTP, DynamoDB, Cognito, APNs. In `src/adapters/`.                                                                            |
| Route table       | A function's routes, keyed by API Gateway route key (`GET /v1/trips/{id}`), each mapped to its handler code. In `src/adapters/http/routes/`.                                           |
| Composition root  | The one place that builds the concrete adapters and use cases for each Lambda function, once per cold start: `src/handlers/container.ts`.                                              |
| Epic              | A large piece of work: one `epic/<tag>` branch plus one Task Master tag holding its tasks.                                                                                             |

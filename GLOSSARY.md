# Glossary

The shared language of this project, used in code, tests, docs and commit messages. Definitions only, no implementation details. Settle an ambiguous or missing term with the user and add it here in the same change.

| Term        | Meaning                                                                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Trip        | A user's planned journey: an optional name and an ordered list of destinations. Owned by one user.                                           |
| Destination | A place within a trip, with its timing and a palette color.                                                                                  |
| Revision    | A trip's version number. It goes up by one on every change and is sent as the `ETag`. A replace must name the current revision (`If-Match`). |
| User        | A person with an Imontour account, created by their first authenticated request.                                                             |
| Identity    | A sign-in provider account (Apple or Google) linked to one user. A user may have several.                                                    |
| Device      | One app installation registered for push notifications, keyed by its install id.                                                             |
| Install id  | The app-generated id of one installation on one device, stable until the app is deleted.                                                     |
| Epic        | A large piece of work: one `epic/<tag>` branch plus one Task Master tag holding its tasks.                                                   |

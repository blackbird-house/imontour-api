/**
 * Domain errors — pure, no framework dependency.
 * Infrastructure and application layers catch these and translate them to HTTP responses.
 */

export class DomainError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DomainError'
  }
}

/** A trip with this id already exists for this user. */
export class DuplicateTripError extends DomainError {
  constructor() {
    super('Trip already exists')
    this.name = 'DuplicateTripError'
  }
}

/** The requested resource does not exist (or does not belong to this user). */
export class NotFoundError extends DomainError {
  constructor(message = 'Not found') {
    super(message)
    this.name = 'NotFoundError'
  }
}

/** Optimistic concurrency check failed — revision is stale. */
export class StaleRevisionError extends DomainError {
  constructor(readonly currentRevision: number) {
    super('Revision is stale')
    this.name = 'StaleRevisionError'
  }
}

/** Required precondition header was absent. */
export class PreconditionRequiredError extends DomainError {
  constructor() {
    super('If-Match header is required')
    this.name = 'PreconditionRequiredError'
  }
}

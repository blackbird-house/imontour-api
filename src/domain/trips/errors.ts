/** Trip domain errors. The adapters translate them for their callers (HTTP status codes live there). */

import { DomainError } from '../shared/errors.js'

/** A trip with this id already exists for this user. */
export class DuplicateTripError extends DomainError {
  constructor() {
    super('Trip already exists')
    this.name = 'DuplicateTripError'
  }
}

/** The caller's expected revision is not the stored one: someone else changed the trip first. */
export class StaleRevisionError extends DomainError {
  constructor(readonly currentRevision: number) {
    super('Revision is stale')
    this.name = 'StaleRevisionError'
  }
}

/** A whole-document replace must say which revision it replaces. */
export class RevisionRequiredError extends DomainError {
  constructor() {
    super('An expected revision is required to replace a trip')
    this.name = 'RevisionRequiredError'
  }
}

/** The trip document breaks a document rule (schema version, destination count). */
export class InvalidTripError extends DomainError {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidTripError'
  }
}

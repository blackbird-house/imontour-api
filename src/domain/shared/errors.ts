/**
 * Domain errors shared by every area. Pure, no framework dependency.
 * The HTTP adapters map them to responses; the domain never knows the status codes.
 */

export class DomainError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DomainError'
  }
}

/** The requested resource does not exist (or does not belong to this user). */
export class NotFoundError extends DomainError {
  constructor(message = 'Not found') {
    super(message)
    this.name = 'NotFoundError'
  }
}

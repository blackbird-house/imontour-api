/** User entity. Pure types — no I/O, no framework. */

export type User = {
  id: string
  displayName: string | null
  email: string | null
  locale: string | null
  createdAt: string
  updatedAt: string
}

export type UpdateUserInput = {
  displayName?: string | null
  locale?: string | null
}

/** An identity links a provider's (issuer, subject) pair to our own userId. */
export type Identity = {
  issuer: string
  subject: string
  email?: string
}

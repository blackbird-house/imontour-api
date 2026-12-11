/** Driven port: new unique ids. Use cases and adapters take it instead of calling `randomUUID()`. */
export interface IdGenerator {
  /** A new random UUID. */
  newId(): string
}

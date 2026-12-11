/** Driven port: the current time. Use cases and adapters take it instead of calling `new Date()`. */
export interface Clock {
  now(): Date
}

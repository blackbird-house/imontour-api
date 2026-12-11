/**
 * One page of a list, and the cursor that asks for the next one.
 * The cursor is an opaque string: the adapter that issues it owns its encoding (for DynamoDB,
 * `adapters/dynamo/cursor.ts`); callers only pass it back.
 */

export type Cursor = string

export type PageRequest = { limit: number; cursor?: Cursor }

export type Page<T> = {
  items: T[]
  nextCursor: Cursor | null
}

/** The cursor is not one this API issued (or is damaged). */
export class InvalidCursorError extends Error {
  constructor() {
    super('invalid cursor')
    this.name = 'InvalidCursorError'
  }
}

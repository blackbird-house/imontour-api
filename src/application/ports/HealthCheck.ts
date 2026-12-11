/** Driven port: liveness check for the backing store. Implemented by adapters/dynamo/DynamoHealthCheck. */
export interface HealthCheck {
  /** Resolves when the store answers; rejects when it does not or times out. */
  ping(): Promise<void>
}

/** Port: liveness check for the backing store. */
export interface HealthPort {
  /** Resolves when the store answers; rejects when it does not or times out. */
  ping(): Promise<void>
}

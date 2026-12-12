import { NotFoundError } from '../../domain/shared/errors.js'
import { markAfterWrite, type RescheduleMarker } from '../push/ReminderLedger.js'
import type { TripRepository } from './TripRepository.js'

export type DeleteTripInput = { userId: string; tripId: string }

/** Deletes one of the user's trips. Throws NotFoundError when it does not exist. */
export class DeleteTrip {
  constructor(
    private readonly trips: TripRepository,
    private readonly reschedule: RescheduleMarker,
  ) {}

  async execute(input: DeleteTripInput): Promise<void> {
    await this.reschedule.mark([input.userId])
    const deleted = await this.trips.remove(input.userId, input.tripId)
    if (!deleted) throw new NotFoundError()
    await markAfterWrite(this.reschedule, input.userId)
  }
}

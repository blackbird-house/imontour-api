import type { Clock } from '../ports/Clock.js'
import type { IdGenerator } from '../ports/IdGenerator.js'
import type { RescheduleMarker } from '../push/ReminderLedger.js'
import { CreateTrip } from './CreateTrip.js'
import { DeleteTrip } from './DeleteTrip.js'
import { GetTrip } from './GetTrip.js'
import { ListTrips } from './ListTrips.js'
import { RenameTrip } from './RenameTrip.js'
import { ReplaceTrip } from './ReplaceTrip.js'
import type { TripRepository } from './TripRepository.js'

/** The trip use cases, as the HTTP adapters receive them. */
export type TripUseCases = {
  listTrips: ListTrips
  getTrip: GetTrip
  createTrip: CreateTrip
  replaceTrip: ReplaceTrip
  renameTrip: RenameTrip
  deleteTrip: DeleteTrip
}

export function createTripUseCases(deps: {
  trips: TripRepository
  clock: Clock
  ids: IdGenerator
  /**
   * Marks the user's push reminders for recomputing on every trip write, before it (so a crash after the write
   * still reschedules) and after it (so a tick that read the old data meanwhile cannot clear the mark this write
   * needs). docs/push/decisions.md, decision 2.
   */
  reschedule: RescheduleMarker
}): TripUseCases {
  const { trips, clock, ids, reschedule } = deps
  return {
    listTrips: new ListTrips(trips),
    getTrip: new GetTrip(trips),
    createTrip: new CreateTrip(trips, clock, ids, reschedule),
    replaceTrip: new ReplaceTrip(trips, clock, reschedule),
    renameTrip: new RenameTrip(trips, clock, reschedule),
    deleteTrip: new DeleteTrip(trips, reschedule),
  }
}

import type { Clock } from '../ports/Clock.js'
import type { IdGenerator } from '../ports/IdGenerator.js'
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

export function createTripUseCases(deps: { trips: TripRepository; clock: Clock; ids: IdGenerator }): TripUseCases {
  const { trips, clock, ids } = deps
  return {
    listTrips: new ListTrips(trips),
    getTrip: new GetTrip(trips),
    createTrip: new CreateTrip(trips, clock, ids),
    replaceTrip: new ReplaceTrip(trips, clock),
    renameTrip: new RenameTrip(trips, clock),
    deleteTrip: new DeleteTrip(trips),
  }
}

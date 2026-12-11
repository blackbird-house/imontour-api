/** The Clock port on the system clock. */

import type { Clock } from '../../application/ports/Clock.js'

export const systemClock: Clock = { now: () => new Date() }

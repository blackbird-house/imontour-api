/** The IdGenerator port on `crypto.randomUUID`. */

import { randomUUID } from 'node:crypto'
import type { IdGenerator } from '../../application/ports/IdGenerator.js'

export const randomIds: IdGenerator = { newId: () => randomUUID() }

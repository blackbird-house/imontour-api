/**
 * Driven port: reads everything stored about a user for an operator access request (GDPR etc.).
 * Returns everything stored about a user, found by email.
 */

import type { Device } from '../../domain/devices/Device.js'
import type { Destination } from '../../domain/trips/Trip.js'

export type UserExport = {
  user: {
    id: string
    displayName: string | null
    email: string | null
    locale: string | null
    createdAt: string
    updatedAt: string
  }
  identities: { issuer: string; subject: string }[]
  trips: {
    id: string
    name: string | null
    schemaVersion: number
    revision: number
    destinations: Destination[]
    createdAt: string
    updatedAt: string
  }[]
  /** Push registrations (one per app install), with the APNs token and notification choices. */
  devices: (Device & { installId: string })[]
}

export interface UserExportReader {
  findByEmail(email: string): Promise<UserExport[]>
}

/**
 * Composition root — the only file that imports from all layers.
 * Instantiates every adapter and injects it into every service.
 * No business logic here.
 */

import { AppleTokenRevoker, NoopAppleRevoker } from './auth/AppleRevoker.js'
import { NoopIdentityProviderAdmin } from './auth/IdentityProviderAdmin.js'
import { JwtVerifier } from './auth/JwtVerifier.js'
import type { AppConfig } from './env.js'
import { FileRemoteConfigAdapter } from './infrastructure/config/FileRemoteConfigAdapter.js'
import { createDynamoClient } from './infrastructure/dynamo/client.js'
import { DynamoExportService } from './infrastructure/dynamo/DynamoExportService.js'
import { DynamoHealthAdapter } from './infrastructure/dynamo/DynamoHealthAdapter.js'
import { DynamoIdentityRepository } from './infrastructure/dynamo/DynamoIdentityRepository.js'
import { DynamoTripRepository } from './infrastructure/dynamo/DynamoTripRepository.js'
import { DynamoUserRepository } from './infrastructure/dynamo/DynamoUserRepository.js'
import { TripService } from './domain/trips/TripService.js'
import { UserService } from './domain/users/UserService.js'
import type { AppDeps } from './application/App.js'

export function buildDeps(config: AppConfig): AppDeps {
  const db = createDynamoClient()
  const table = config.dynamoTable

  // Infrastructure adapters.
  const tripRepo      = new DynamoTripRepository(db, table)
  const userRepo      = new DynamoUserRepository(db, table)
  const identityRepo  = new DynamoIdentityRepository(db, table)
  const exportService = new DynamoExportService(db, table)
  const health        = new DynamoHealthAdapter(db, table)
  const remoteConfig  = new FileRemoteConfigAdapter(config.configFile)

  // Auth adapters.
  const verifier      = new JwtVerifier(config.auth)
  const identityAdmin = new NoopIdentityProviderAdmin()
  const appleRevoker  = config.apple ? new AppleTokenRevoker(config.apple) : new NoopAppleRevoker()

  // Domain services (use cases) — receive ports, not adapters.
  const tripService = new TripService(tripRepo)
  const userService = new UserService(userRepo)

  return {
    tripService,
    userService,
    exportService,
    verifier,
    identityRepo,
    identityAdmin,
    appleRevoker,
    health,
    remoteConfig,
    ...(config.adminApiKey ? { adminApiKey: config.adminApiKey } : {}),
  }
}

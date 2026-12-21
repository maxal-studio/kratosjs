// The auth store (KratosJs 5.0 guards): contract, MikroORM implementation, registration, pruning.
export type { AuthStore, CodeResult, SessionStage, StoredIdentity, StoredSession, StoredToken } from './types.js';
export { MikroOrmAuthStore } from './mikroOrm/MikroOrmAuthStore.js';
export type { AuthStorePruneResult, MikroOrmAuthStoreOptions } from './mikroOrm/MikroOrmAuthStore.js';
export { authEntities } from './mikroOrm/schema.js';
export { authMigrations, AUTH_MIGRATION_NAME } from './mikroOrm/migrations.js';
export type { AuthMigrationClass, AuthMigrationDialect } from './mikroOrm/migrations.js';
export { registerAuthStore, authStoreSchema, AUTH_STORE_SCHEMA } from './mikroOrm/register.js';
export { scheduleAuthStorePrune, DEFAULT_PRUNE_INTERVAL_MS } from './prune.js';
export type { AuthStorePruneOptions, AuthStorePruneSchedule } from './prune.js';
export { runAuthStoreContract } from './contract.js';
export type { AuthStoreContractTestTools, AuthStoreContractOptions } from './contract.js';

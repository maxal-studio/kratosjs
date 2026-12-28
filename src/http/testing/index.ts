// Exported via the `@maxal_studio/kratosjs/testing` subpath (kept out of the main
// barrel). The contract suite does NOT import vitest — the calling test file
// injects { describe, it, expect, beforeAll, afterAll } via config.test.
export { InMemoryHttpAdapter } from './InMemoryHttpAdapter';
export { runHttpAdapterContractSuite, createStubPanel } from './contractSuite';
export type { HttpContractSuiteConfig, ContractSuiteTestTools } from './contractSuite';
export { createTestClient } from './testClient';
export type { TestClient, TestResponse, TestRequestOptions, TestLoginCredentials, TestSession } from './testClient';
// Auth for tests: a store and a user source that need no database
export { MemoryAuthStore } from '../../auth/store/memory';
export { MemoryOAuthServerStore } from '../../auth/oauthServer/memoryStore';
export { memoryUsers } from '../../auth/users';
export type { MemoryUser, MemoryUsersOptions, MemoryUserSource } from '../../auth/users';
export { runAuthStoreContract } from '../../auth/store/contract';
export type { AuthStoreContractTestTools, AuthStoreContractOptions } from '../../auth/store/contract';

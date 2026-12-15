import type { Migration } from '@mikro-orm/migrations';

/**
 * The app's migrations, run in this order on every boot (src/panel.ts registers them).
 * After `npm run migration:create`, import the new class and append it, e.g.:
 *
 *   import { Migration20260101000000 } from './Migration20260101000000';
 *   export const migrations = [Migration20260101000000];
 *
 * test/migrations.test.ts fails when a migration file is missing from this list.
 */
export const migrations: Array<new (...args: any[]) => Migration> = [];

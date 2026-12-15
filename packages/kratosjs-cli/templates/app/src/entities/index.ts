import { User } from './User';

/**
 * Every entity of the app, for the MikroORM CLI (src/mikro-orm.config.ts). The panel
 * also collects the entities of its resources, but `migration:create` only sees these.
 */
export const entities = [User];

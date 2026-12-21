import type { DriverDescriptor } from './drivers';

/** Primary key style of the generated entities: auto-increment number (default) or UUID. */
export type IdKind = 'increment' | 'uuid';

export const ID_KINDS: IdKind[] = ['increment', 'uuid'];

export interface IdTokens {
	/** Extra import lines for the entity file (each ending in a newline), or '' */
	entityImports: string;
	/** Primary-key properties (inside `properties: { ... }`, two-tab indented continuation) */
	idProps: string;
	/** Primary-key fields of the entity interface (one-tab indented continuation) */
	idInterfaceFields: string;
}

/**
 * The database default of a UUID key, per driver. `onCreate` fills the key for `em.create` +
 * `flush` (every KratosJs write path), but `em.insert` / `em.insertMany` and raw SQL skip it
 * (Gamnoid #23): the column default covers them. SQLite has no UUID function.
 *
 * MySQL reports the expression default of a varchar column as the string `'uuid()'`, which
 * MikroORM 7 never matches to `(UUID())`, so every schema diff (`migration:create`) would
 * re-emit `alter table … modify id … default (UUID())`: `ignoreSchemaChanges` stops that.
 */
const UUID_DEFAULT: Partial<Record<DriverDescriptor['key'], string>> = {
	postgresql: "defaultRaw: 'gen_random_uuid()', ",
	mysql: "defaultRaw: '(UUID())', ignoreSchemaChanges: ['default'], ",
	mariadb: "defaultRaw: '(UUID())', ignoreSchemaChanges: ['default'], ",
};

/** The primary-key pieces of an entity for a driver and id style. */
export function idTokens(driver: DriverDescriptor, id: IdKind): IdTokens {
	if (driver.kind === 'mongo') {
		return {
			entityImports: '',
			idProps: `_id: { type: 'ObjectId', primary: true },\n\t\tid: { type: 'string', serializedPrimaryKey: true },`,
			idInterfaceFields: `_id: any;\n\tid: string;`,
		};
	}
	if (id === 'uuid') {
		return {
			entityImports: "import { randomUUID } from 'crypto';\n",
			idProps: `id: { type: 'uuid', primary: true, ${UUID_DEFAULT[driver.key] ?? ''}onCreate: () => randomUUID() },`,
			idInterfaceFields: `id: string;`,
		};
	}
	return {
		entityImports: '',
		idProps: `id: { type: 'number', primary: true, autoincrement: true },`,
		idInterfaceFields: `id: number;`,
	};
}

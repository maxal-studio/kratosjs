import type { AuthUser } from '../auth/types';
import { getLogger } from '../http/logger';
import type { Panel } from '../Panel';
import type { TableBuilder } from '../tablebuilder/table/TableBuilder';
import { checkOperationAccess } from './access';
import type { RegisteredResource } from './types';

/** What a list row carries its links' record ids in, by column (`deeplink({ idField })`). */
export const ROW_LINKS_KEY = '__links';

/**
 * A table with the column links this user may follow: one to a resource they cannot read or a
 * page they cannot open is left out (its cell shows plain text), and one that opens the edit form
 * opens the record when they cannot edit. A check that fails counts as refused. A slug the panel
 * does not have keeps its link.
 */
export async function withFollowableLinks<T extends { columns?: any[] }>(
	panel: Panel,
	schema: T,
	user?: AuthUser,
): Promise<T> {
	const columns = schema?.columns ?? [];
	if (!columns.some(column => column?.deeplink)) return schema;

	// Several columns often link to one resource
	const checks = new Map<string, Promise<boolean>>();
	const once = (key: string, check: () => Promise<boolean>): Promise<boolean> => {
		let result = checks.get(key);
		if (!result) {
			result = check().catch(error => {
				getLogger().error(`The links to the ${key} are left out: the access check failed`, { error });
				return false;
			});
			checks.set(key, result);
		}
		return result;
	};
	const mayOpenPage = (slug: string) =>
		once(`page "${slug}"`, async () => {
			const { pageAccessCheck } = panel.hooks;
			return !pageAccessCheck || !panel.getPages().has(slug) || Boolean(await pageAccessCheck(slug, user));
		});
	const mayUse = (slug: string, operation: 'read' | 'update') =>
		once(`resource "${slug}" (${operation})`, async () => {
			const registered = panel.getResource(slug);
			return !registered || (await checkOperationAccess(panel, registered, operation, user)).allowed;
		});

	return {
		...schema,
		columns: await Promise.all(
			columns.map(async column => {
				const link = column?.deeplink;
				if (!link) return column;
				const { deeplink: _deeplink, ...plain } = column;
				if (link.page) return (await mayOpenPage(link.page)) ? column : plain;
				if (!link.resource) return column;
				if (!(await mayUse(link.resource, 'read'))) return plain;
				if (link.edit && !(await mayUse(link.resource, 'update'))) {
					return { ...column, deeplink: { ...link, edit: false } };
				}
				return column;
			}),
		),
	};
}

const isKeyValue = (value: any): boolean => typeof value !== 'object' || typeof value.toHexString === 'function';

/** The names of the key at the end of a relation, for adapters that cannot tell. */
const USUAL_KEYS = ['id', '_id'];

/**
 * The record id that `idField` names in a row: `game` and `game.id` give the related record's
 * key, whether the relation is loaded or only its key is in the row. Undefined for anything the
 * row does not hold, never the key of another record than the one named.
 */
function linkedKey(row: any, path: string, adapter: RegisteredResource['adapter']): string | undefined {
	const names = path.split('.');
	let value = row;
	for (let i = 0; i < names.length; i++) {
		value = value?.[names[i]];
		if (value === null || value === undefined) return undefined;
		const rest = names.slice(i + 1);
		const keys = adapter.relationKeyNames?.(names.slice(0, i + 1).join('.')) ?? USUAL_KEYS;
		const endsAtKey = rest.length === 0 || (rest.length === 1 && keys.includes(rest[0]));
		if (isKeyValue(value)) return endsAtKey && value !== '' ? asId(value) : undefined;
		if (endsAtKey) {
			const key = keys.map(name => value[name]).find(found => found !== undefined && found !== null);
			return key !== undefined && isKeyValue(key) ? asId(key) : undefined;
		}
	}
	return undefined;
}

const asId = (key: any): string => (typeof key?.toHexString === 'function' ? key.toHexString() : String(key));

/**
 * The record ids of the rows' links (`deeplink({ idField })`), read on the server so that the id
 * needs no column. From the table as the user sees it, so a hidden column gives no id. Undefined
 * when the table has no such link.
 */
export async function rowLinksFor(
	panel: Panel,
	registered: RegisteredResource,
	visibleSchema: any,
	rows: any[],
	user?: AuthUser,
): Promise<Record<string, string>[] | undefined> {
	const withField = ((visibleSchema?.columns ?? []) as any[]).filter(
		// (a masked id is refused at start; a table built per request may still name one)
		column => column?.deeplink?.idField && !readsMasked(panel, registered, column.deeplink.idField),
	);
	if (withField.length === 0) return undefined;
	const { columns } = await withFollowableLinks(panel, { columns: withField }, user);
	return rows.map(row => {
		const links: Record<string, string> = {};
		for (const column of columns) {
			const key = column.deeplink && linkedKey(row, column.deeplink.idField, registered.adapter);
			if (key !== undefined) links[column.name] = key;
		}
		return links;
	});
}

/** Whether a path, or a part of it, is a masked property. */
const readsMasked = (panel: Panel, registered: RegisteredResource, path: string): boolean => {
	const names = path.split('.');
	return names.some((_, i) => panel.masking.isMasked(registered, names.slice(0, i + 1).join('.')));
};

/** The relations a table loads, as paths (`game`, `sale.game`). */
const loadedPaths = (populate: any, before = ''): string[] =>
	(Array.isArray(populate) ? populate : [populate]).flatMap(option => {
		const path = typeof option === 'string' ? option : option?.path;
		if (!path) return [];
		return [before + path, ...loadedPaths(option.populate ?? [], `${before}${path}.`)];
	});

/** The row fields the links read, for the list query. */
export const linkFields = (table: TableBuilder): string[] =>
	table
		.getColumns()
		.map((column: any) => column.getDeeplink?.()?.idField)
		.filter((path): path is string => typeof path === 'string')
		.map(path => path.split('.')[0]);

/** Refuse at start a link whose id a list row can never hold. */
export function assertLinks(panel: Panel, registered: RegisteredResource): void {
	const slug = registered.resourceClass.getSlug();
	const table = panel.resourceTable(registered);
	for (const column of table.getColumns() as any[]) {
		const path: string | undefined = column.getDeeplink?.()?.idField;
		if (!path) continue;
		const field = path.split('.')[0];
		const refuse = (why: string): never => {
			throw new Error(
				`[kratosjs] Resource "${slug}": the deeplink of the column "${column.getName()}" reads idField "${path}", ${why}`,
			);
		};
		if (readsMasked(panel, registered, path)) refuse('which is masked (maskedFields).');
		if (registered.adapter.isLoadedInLists?.(field) === false) {
			refuse('which a list does not load (hidden, lazy, or a collection).');
		}
		// Past a relation's key, the related record itself has to be there
		const names = path.split('.');
		const loaded = loadedPaths(table.getPopulate());
		for (let i = 1; i < names.length; i++) {
			const relation = names.slice(0, i).join('.');
			const keys = registered.adapter.relationKeyNames?.(relation);
			if (!keys || (i === names.length - 1 && keys.includes(names[i]))) continue;
			if (!loaded.some(known => known === relation || known.startsWith(`${relation}.`))) {
				refuse(`which needs the relation "${relation}" in the table's populate().`);
			}
		}
	}
}

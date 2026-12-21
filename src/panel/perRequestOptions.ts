import type { KratosRequest } from '../http/types';
import { getRequestContext } from '../RequestContextStorage';
import { resolveFormOptions, type OptionsContext } from '../formbuilder/perRequestOptions';
import type { TableBuilder } from '../tablebuilder/table/TableBuilder';
import type { Action } from '../tablebuilder/table/actions/Action';
import type { SerializedTable } from '../tablebuilder/types';

/** The `{ user, em }` a per-request options function receives for this request. */
export function optionsContextOf(req: KratosRequest): OptionsContext {
	return { user: req.authUser, em: getRequestContext()?.em };
}

/** The table's actions by kind, for matching serialized actions to their builders. */
function actionsByKind(table: TableBuilder): Record<'actions' | 'bulkActions' | 'headerActions', Action[]> {
	return {
		actions: table.getActions(),
		bulkActions: table.getBulkActions(),
		headerActions: table.getHeaderActions(),
	};
}

/**
 * Fill in the per-request options of a serialized table (`schema`, possibly already
 * reduced by a plugin hook) from its builder: `SelectFilter.options(async …)` and the
 * selects of the actions' forms. Returns a copy; `schema` is not changed.
 */
export async function resolveTableOptions(
	table: TableBuilder,
	schema: SerializedTable,
	context: OptionsContext,
): Promise<SerializedTable> {
	const next: any = { ...schema };

	if (Array.isArray(schema.filters) && schema.filters.some((f: any) => f?.asyncOptions === true)) {
		const builders = new Map<string, any>();
		for (const filter of table.getFilters() as any[]) {
			if (filter.hasPerRequestOptions?.()) builders.set(filter.getName(), filter);
		}
		next.filters = await Promise.all(
			schema.filters.map(async (filter: any) => {
				const builder = filter?.asyncOptions === true ? builders.get(filter.name) : undefined;
				return builder ? { ...filter, options: await builder.resolveOptions(context) } : filter;
			}),
		);
	}

	const kinds = actionsByKind(table);
	for (const kind of Object.keys(kinds) as Array<keyof typeof kinds>) {
		const list = (schema as any)[kind] as any[] | undefined;
		if (!Array.isArray(list)) continue;
		next[kind] = await Promise.all(list.map(action => resolveActionForm(kinds[kind], action, context)));
	}
	return next;
}

/** A serialized action with its form's per-request options resolved. */
export async function resolveActionForm(candidates: Action[], action: any, context: OptionsContext): Promise<any> {
	if (!action?.form) return action;
	const builder = candidates.find(a => a.getName() === action.name)?.getFormBuilder();
	const form = await resolveFormOptions(builder, action.form, context);
	return form === action.form ? action : { ...action, form };
}

/** The builder of a serialized action: same name, and a bulk action only for a bulk one. */
export function actionBuilderFor(table: TableBuilder, definition: { name: string; type?: string }): Action | undefined {
	const kinds = actionsByKind(table);
	const lists =
		definition.type === 'bulk-action'
			? [kinds.bulkActions]
			: [kinds.actions, kinds.headerActions, kinds.bulkActions];
	for (const list of lists) {
		const found = list.find(a => a.getName() === definition.name);
		if (found) return found;
	}
	return undefined;
}

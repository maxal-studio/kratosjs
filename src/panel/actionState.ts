import type { AuthUser } from '../auth/types';
import type { TableBuilder } from '../tablebuilder/table/TableBuilder';
import type { Action, ActionState } from '../tablebuilder/table/actions/Action';
import type { SerializedTable } from '../tablebuilder/types';
import type { ActionHandler } from './types';

/** The key of the per-row action states in list answers. */
export const ROW_ACTIONS_KEY = '__actions';

/** True when a row or bulk action of the table has a `visible` or `disabled` condition. */
export function hasConditionalRecordActions(table: TableBuilder): boolean {
	return [...table.getActions(), ...table.getBulkActions()].some(action => action.hasConditions());
}

/**
 * The row and bulk actions the user is offered (in `visibleSchema`, after the panel's
 * `tableSchemaFilter`) that have a `visible` or `disabled` condition. Actions that share a
 * name (a row and a bulk `approve`) are all returned: the action endpoint cannot tell them
 * apart, so their states are merged (see {@link actionStatesFor}).
 */
export function conditionalRecordActions(table: TableBuilder, visibleSchema: SerializedTable | undefined): Action[] {
	const offered = new Set(
		[...(visibleSchema?.actions ?? []), ...(visibleSchema?.bulkActions ?? [])].map((a: any) => a?.name),
	);
	return [...table.getActions(), ...table.getBulkActions()].filter(
		action => action.hasConditions() && offered.has(action.getName()),
	);
}

/**
 * The state of each conditional action for each record (in the records' order), or
 * `undefined` when no offered action has a condition. Actions sharing a name merge: visible
 * when every one is visible, disabled when one is disabled (as {@link actionAllowedFor}
 * enforces).
 */
export async function actionStatesFor(
	actions: Action[],
	records: any[],
	user: AuthUser | undefined,
): Promise<Array<Record<string, ActionState>> | undefined> {
	if (actions.length === 0 || records.length === 0) return undefined;
	return Promise.all(
		records.map(async record => {
			const states: Record<string, ActionState> = {};
			for (const action of actions) {
				const state = await action.stateFor({ record, user });
				const seen = states[action.getName()];
				states[action.getName()] = seen
					? { visible: seen.visible && state.visible, disabled: seen.disabled || state.disabled }
					: state;
			}
			return states;
		}),
	);
}

/**
 * Every row, bulk and header action of the table with this name. The action endpoint
 * receives only a name, so each of them must allow the run.
 */
export function actionsNamed(table: TableBuilder, name: string): Action[] {
	return [...table.getActions(), ...table.getBulkActions(), ...table.getHeaderActions()].filter(
		action => action.getName() === name,
	);
}

/**
 * The inline handler (`Action.action(fn)`) of the first of these actions that has one. Core
 * runs it when the resource's static `actions()` has no handler of that name.
 */
export function inlineActionHandler(actions: Action[]): ActionHandler | undefined {
	for (const action of actions) {
		const handler = action.getHandler() ?? action.getActionCallback();
		if (handler) return handler as ActionHandler;
	}
	return undefined;
}

/** {@link actionAllowedFor} for every action of the list (all must allow the run). */
export async function actionsAllowedFor(
	actions: Action[],
	records: any[],
	user: AuthUser | undefined,
): Promise<boolean> {
	for (const action of actions) {
		if (!(await actionAllowedFor(action, records, user))) return false;
	}
	return true;
}

/**
 * Whether the action may run on these records for this user: visible and not disabled
 * for every one of them (for none, a header action, evaluated without a record).
 */
export async function actionAllowedFor(
	action: Action | undefined,
	records: any[],
	user: AuthUser | undefined,
): Promise<boolean> {
	if (!action || !action.hasConditions()) return true;
	const targets = records.length > 0 ? records : [undefined];
	for (const record of targets) {
		const state = await action.stateFor({ record, user });
		if (!state.visible || state.disabled) return false;
	}
	return true;
}

/**
 * The header actions of a serialized table for this user: those whose condition hides
 * them are left out, disabled ones are marked `disabled: true`.
 */
export async function applyHeaderActionStates(
	table: TableBuilder,
	schema: SerializedTable,
	user: AuthUser | undefined,
): Promise<SerializedTable> {
	if (!Array.isArray(schema.headerActions)) return schema;
	const builders = new Map(table.getHeaderActions().map(action => [action.getName(), action]));
	const kept: any[] = [];
	for (const action of schema.headerActions) {
		const builder = builders.get(action.name);
		if (!builder?.hasConditions()) {
			kept.push(action);
			continue;
		}
		const state = await builder.stateFor({ user });
		if (!state.visible) continue;
		kept.push(state.disabled ? { ...action, disabled: true } : action);
	}
	return { ...schema, headerActions: kept.length > 0 ? kept : undefined };
}

/** Leave out the actions that declare `.writes()` (for a user who cannot edit). */
export function withoutWritingActions<T extends { actions?: any[]; bulkActions?: any[]; headerActions?: any[] }>(
	schema: T,
): T {
	const keep = (list: any[] | undefined) => (Array.isArray(list) ? list.filter(a => a?.writes !== true) : list);
	return {
		...schema,
		...(schema.actions ? { actions: keep(schema.actions) } : {}),
		...(schema.bulkActions ? { bulkActions: keep(schema.bulkActions) } : {}),
		...(schema.headerActions ? { headerActions: keep(schema.headerActions) } : {}),
	};
}

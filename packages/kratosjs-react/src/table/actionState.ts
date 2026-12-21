/**
 * Per-record action state sent by the server (Gamnoid #7): list rows carry
 * `__actions: { [name]: { visible, disabled } }` for the actions that have a `visible` or
 * `disabled` condition, a record answer asked with `?actions=1` carries it in
 * `metadata.actions`. Actions without an entry are shown and enabled. The server enforces
 * the same conditions when the action runs, so this is display only.
 */
export const ROW_ACTIONS_KEY = '__actions';

export interface ActionState {
	visible: boolean;
	disabled: boolean;
}

export type ActionStates = Record<string, Partial<ActionState>> | undefined;

/** The states a row carries (`row.__actions`), if any. */
export function statesOfRow(row: any): ActionStates {
	const states = row?.[ROW_ACTIONS_KEY];
	return states && typeof states === 'object' ? states : undefined;
}

/** The actions to show for one record: hidden ones left out, disabled ones marked `disabled`. */
export function actionsForRecord<T extends { name: string }>(
	actions: T[] | undefined,
	states: ActionStates,
): Array<T & { disabled?: boolean }> {
	if (!actions) return [];
	if (!states) return actions;
	const shown: Array<T & { disabled?: boolean }> = [];
	for (const action of actions) {
		const state = states[action.name];
		if (state?.visible === false) continue;
		shown.push(state?.disabled === true ? { ...action, disabled: true } : action);
	}
	return shown;
}

/**
 * The bulk actions to show for a selection: an action hidden for any selected row is left
 * out, one disabled for any selected row is marked `disabled`.
 */
export function actionsForSelection<T extends { name: string }>(
	actions: T[] | undefined,
	selectedRows: any[],
): Array<T & { disabled?: boolean }> {
	if (!actions) return [];
	const shown: Array<T & { disabled?: boolean }> = [];
	for (const action of actions) {
		const states = selectedRows.map(row => statesOfRow(row)?.[action.name]);
		if (states.some(state => state?.visible === false)) continue;
		shown.push(states.some(state => state?.disabled === true) ? { ...action, disabled: true } : action);
	}
	return shown;
}

import { useFormContext, useWatch } from 'react-hook-form';
import { useMaskedForm, withMasks } from '../masked/MaskedForm';
import { scopedPath, useRowScope, withRowValues } from '../runtime/valueScope';

const EMPTY: Record<string, any> = {};

/** Write `value` at a dot path ("address.city") into `target`. */
function setPath(target: Record<string, any>, path: string, value: unknown) {
	const keys = path.split('.');
	let node = target;
	keys.slice(0, -1).forEach(k => {
		if (node[k] === undefined || node[k] === null || typeof node[k] !== 'object') node[k] = {};
		node = node[k];
	});
	node[keys[keys.length - 1]] = value;
}

/**
 * Form values for condition evaluation, subscribed to only the given field names so
 * the component re-renders when one of them changes — not on every keystroke in the
 * form. `null` means "unknown dependencies": watch the whole form. A masked field the user
 * does not change counts with its mask: it has a value, which the form does not hold. In a
 * Repeater row, the names of the row's own fields are read from the row.
 */
export function useWatchedValues(names: string[] | null): Record<string, any> {
	const { control } = useFormContext();
	const masked = useMaskedForm();
	const scope = useRowScope();
	const watchAll = names === null;
	const paths = names?.map(name => scopedPath(scope, name));
	const watched = useWatch({ control, name: paths as any, disabled: names?.length === 0 });

	if (watchAll) return withRowValues(withMasks((watched as Record<string, any>) || EMPTY, masked), scope);
	if (names.length === 0) return EMPTY;
	const values = watched as unknown[];
	const state: Record<string, any> = {};
	names.forEach((name, i) => {
		const path = paths![i];
		const mask = masked.changing.has(path) ? undefined : masked.masks[path];
		setPath(state, name, mask ?? values?.[i]);
	});
	return state;
}

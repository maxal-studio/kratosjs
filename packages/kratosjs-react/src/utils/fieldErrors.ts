import type { FieldErrors, FieldError } from 'react-hook-form';
import type { SerializedComponent } from '@maxal_studio/kratosjs';
import { isLayout, someComponent } from '../runtime/formTraversal';

const isError = (node: any): node is FieldError => Boolean(node && (node.type || node.message));

/**
 * Resolve a React Hook Form error by its (possibly nested) field-name path.
 *
 * RHF stores errors for nested / array fields as nested objects — e.g. a field
 * registered as `items.0.name` lives at `errors.items[0].name`, NOT at the flat
 * key `errors['items.0.name']`. Field components therefore can't find the error
 * for a Repeater row (or any dotted name) with a plain `errors[name]` lookup.
 *
 * This walks the dot/bracket path so both flat names (`email`) and nested ones
 * (`items.0.name`, `items[0].name`) resolve correctly. The error of a list as a whole
 * (a Repeater's `minItems`) is kept by RHF under `root`, next to those of its rows.
 */
export function getFieldError(errors: FieldErrors | undefined, name: string | undefined): FieldError | undefined {
	if (!errors || !name) return undefined;

	const segments = name.split(/[.[\]]+/).filter(Boolean);
	let current: any = errors;
	for (const segment of segments) {
		if (current == null) return undefined;
		current = current[segment];
	}

	// A resolved node is an error only when it carries a `type`/`message`; nested
	// containers (e.g. the array node `errors.items`) are not field errors.
	if (isError(current)) return current;
	return isError(current?.root) ? current.root : undefined;
}

/** Every error with the path of its field (`items.0.name`). */
export function listFieldErrors(errors: FieldErrors, path = ''): Array<{ name: string; error: FieldError }> {
	return Object.entries(errors).flatMap(([key, node]: [string, any]) => {
		if (!node || typeof node !== 'object') return [];
		const name = key === 'root' ? path : path ? `${path}.${key}` : key;
		// (a field can be named `type` or `message`: an error's own ones are texts)
		if (typeof node.type !== 'string' && typeof node.message !== 'string') return listFieldErrors(node, name);
		// The error of a list can have those of its rows next to it
		const { type, message, ref, types, root, ...rows } = node;
		return [{ name, error: node as FieldError }, ...listFieldErrors(rows, name)];
	});
}

/** Whether `name` is `path`, or a field inside it. */
export const isWithin = (name: string, path: string): boolean => name === path || name.startsWith(`${path}.`);

/** Whether one of these components, or a field inside them, has an error. */
export function hasErrorIn(
	components: SerializedComponent[],
	errors: FieldErrors,
	counts: (error: FieldError) => boolean = () => true,
): boolean {
	const names = listFieldErrors(errors)
		.filter(({ error }) => counts(error))
		.map(({ name }) => name);
	if (names.length === 0) return false;
	return components.some(component =>
		someComponent(
			component,
			node => Boolean(node.name) && !isLayout(node) && names.some(name => isWithin(name, node.name as string)),
		),
	);
}

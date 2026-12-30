import type { SerializedComponent } from '@maxal_studio/kratosjs';
import { translate } from '../i18n/activeLocale';
import { getChildComponents, isArrayScope } from '../runtime/formTraversal';
import { rowFieldNames } from '../runtime/valueScope';

/** The form's Repeaters (those inside a row are part of its row). */
const repeaters = (components: SerializedComponent[]): SerializedComponent[] =>
	components.flatMap(node => (isArrayScope(node) ? [node] : repeaters(getChildComponents(node))));

/** Whether a row of this Repeater, or of one inside it, has the field. */
const rowHas = (repeater: SerializedComponent, field: string): boolean => {
	const template = getChildComponents(repeater);
	return rowFieldNames(template).has(field) || repeaters(template).some(inner => rowHas(inner, field));
};

/**
 * The field a refused submit is about: the server answers a `ValidationError` with
 * `{ message, field, messageKey?, params? }` (`ApiError.details`). It names a field of a
 * Repeater's row without its row, so that error belongs to the Repeater. `null` when no field of
 * the form is meant, or it cannot be told which one.
 */
export function serverFieldError(
	error: unknown,
	components: SerializedComponent[],
): { name: string; message: string } | null {
	const details = (error as { details?: any } | undefined)?.details;
	const field = details?.field;
	if (typeof field !== 'string') return null;

	const owners = repeaters(components).filter(repeater => rowHas(repeater, field));
	const names = owners.map(repeater => repeater.name as string);
	if (rowFieldNames(components).has(field)) names.push(field);
	if (names.length !== 1) return null;

	const key = `core:${details.messageKey}`;
	const translated = details.messageKey ? translate(key, details.params) : key;
	return { name: names[0], message: translated === key ? String(details.message) : translated };
}

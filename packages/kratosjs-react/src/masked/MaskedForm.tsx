import { createContext, useContext } from 'react';
import { isMask } from './MaskedRecord';

/** The masked values of the record an edit form shows. They are no form values. */
export interface MaskedFormState {
	/** The masks of the record being edited, by field name. */
	masks: Record<string, string>;
	/** The masked fields the user is typing a new value for. */
	changing: ReadonlySet<string>;
	/** Start (`true`) or stop typing a new value for a masked field. */
	setChanging: (name: string, changing: boolean) => void;
}

/** Kept by the form, not by each field: a field in a closed section or a hidden one is not mounted. */
export const MaskedFormContext = createContext<MaskedFormState>({
	masks: {},
	changing: new Set(),
	setChanging: () => {},
});

export const useMaskedForm = (): MaskedFormState => useContext(MaskedFormContext);

/** The fields that keep their value: masked, and not being changed. */
const unchangedNames = ({ masks, changing }: MaskedFormState): string[] =>
	Object.keys(masks).filter(name => !changing.has(name));

/**
 * The form's values with the masks of the unchanged fields, for the conditions and rules that
 * read them: a field that is not sent is not an empty one.
 */
export function withMasks<T extends Record<string, any>>(values: T, form: MaskedFormState): T {
	const names = unchangedNames(form);
	return names.length === 0 ? values : { ...values, ...Object.fromEntries(names.map(n => [n, form.masks[n]])) };
}

/** What the form sends: nothing for the masked fields the user did not change. */
export function withoutUnchanged<T extends Record<string, any>>(values: T, form: MaskedFormState): T {
	const names = unchangedNames(form);
	if (names.length === 0) return values;
	const sent = { ...values };
	for (const name of names) delete sent[name];
	return sent;
}

/** Split an edit form's record into its form values and its masks. */
export function splitMasks(
	values: Record<string, any>,
	isMaskedField: (name: string) => boolean,
): { values: Record<string, any>; masks: Record<string, string> } {
	const masks: Record<string, string> = {};
	const rest: Record<string, any> = {};
	for (const [name, value] of Object.entries(values)) {
		if (isMask(value) && isMaskedField(name)) masks[name] = value;
		else rest[name] = value;
	}
	return { values: rest, masks };
}

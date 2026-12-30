import { useId } from 'react';
import { useFieldId } from './useFieldId';

interface FieldState {
	error?: { message?: unknown };
	required?: unknown;
	disabled?: boolean;
	/** Whether a helper text or hint is shown below the field */
	described?: unknown;
}

/**
 * The ids and aria attributes that tie a form field's label, control and messages together:
 * `label` for the `<label>`, `control` for an input, `group` for a set of controls (radios, tags,
 * an editor), `messages` for `<FieldMessages>`.
 */
export function useFieldA11y(name: string | undefined, { error, required, disabled, described }: FieldState = {}) {
	const own = useId();
	const id = useFieldId(name);
	const labelId = `${own}label`;
	const errorId = `${own}error`;
	const helpId = `${own}help`;
	const state = {
		'aria-invalid': error ? true : undefined,
		'aria-required': required ? true : undefined,
		'aria-describedby': [error && errorId, described && helpId].filter(Boolean).join(' ') || undefined,
	};
	return {
		label: { id: labelId, htmlFor: id },
		control: { id, ...state },
		group: {
			id,
			role: 'group',
			'aria-labelledby': labelId,
			'aria-describedby': state['aria-describedby'],
			'aria-disabled': disabled || undefined,
		},
		messages: { errorId, helpId },
	};
}

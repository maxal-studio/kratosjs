import type { RHFValidationRules } from '../types';

const isFilled = (value: unknown) => value !== undefined && value !== null && value !== '' && value !== false;

/**
 * The rules of a locked checkbox, switch or radio. react-hook-form takes a disabled one for
 * unchecked, so its own `required` would refuse a value that is there.
 */
export function lockedRules(rules: RHFValidationRules): RHFValidationRules {
	const { required } = rules;
	if (!required) return rules;
	const message = typeof required === 'string' ? required : required.message;
	return {
		...rules,
		required: undefined,
		validate: { ...rules.validate, required: value => isFilled(value) || message },
	};
}

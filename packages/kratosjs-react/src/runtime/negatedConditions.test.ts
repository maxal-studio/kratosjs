import { describe, expect, it } from 'vitest';
import { TextInput } from '@maxal_studio/kratosjs';
import { evaluateCondition } from './conditions';
import { fieldConditionDependencies } from './conditionDeps';

/**
 * `visible(fn)` / `enabled(fn)` used to serialize a closure over the original function,
 * which the browser cannot recompile; the field state never worked. The serialized
 * predicate is now self-contained, and its dependencies are still found.
 */
describe('visible(fn) / enabled(fn) in the admin client', () => {
	it('a field shown only when status is rejected', () => {
		const field = TextInput.make('reason')
			.visible(({ get }: any) => get('status') === 'rejected')
			.toJSON() as any;
		expect(evaluateCondition(field.hiddenFn, { status: 'rejected' })).toBe(false);
		expect(evaluateCondition(field.hiddenFn, { status: 'open' })).toBe(true);
		expect(fieldConditionDependencies(field)).toEqual(['status']);
	});

	it('a field enabled only when editable', () => {
		const field = TextInput.make('amount')
			.enabled(({ get }: any) => get('editable') === true)
			.toJSON() as any;
		expect(evaluateCondition(field.disabledFn, { editable: true })).toBe(false);
		expect(evaluateCondition(field.disabledFn, { editable: false })).toBe(true);
	});
});

import { describe, expect, it } from 'vitest';
import { conditionDependencies, fieldConditionDependencies, ruleDependencies } from './conditionDeps';

describe('conditionDependencies', () => {
	it('static conditions read nothing', () => {
		expect(conditionDependencies(undefined)).toEqual([]);
		expect(conditionDependencies(true)).toEqual([]);
	});

	it('collects fields from a structured condition', () => {
		expect(
			conditionDependencies({
				all: [
					{ op: 'eq', field: 'a', value: 1 },
					{ not: { op: 'truthy', field: 'b.c' } },
					{ op: 'operation', value: 'edit' },
				],
			}),
		).toEqual(['a', 'b.c']);
	});

	it('collects literal get() names from a serialized function', () => {
		expect(conditionDependencies('({ get, operation }) => get(\'a\') === 1 && get("b") > 2')).toEqual(['a', 'b']);
	});

	it('is unknown (null) for computed or renamed access', () => {
		expect(conditionDependencies('({ get }) => get(name)')).toBeNull();
		expect(conditionDependencies("({ get: g }) => g('a')")).toBeNull();
		expect(conditionDependencies("(ctx) => [ctx.get][0]('a')")).toBeNull();
	});
});

describe('field / rule dependencies', () => {
	it('merges hidden and disabled conditions', () => {
		expect(
			fieldConditionDependencies({
				hiddenWhen: { op: 'eq', field: 'a' },
				disabledFn: "({ get }) => get('b')",
			}),
		).toEqual(['a', 'b']);
	});

	it('includes rule condition fields and cross-field targets', () => {
		expect(
			ruleDependencies(
				['required', 'same:password', { rule: 'confirmed', condition: { op: 'truthy', field: 'x' } }],
				'email',
			),
		).toEqual(['password', 'x', 'email_confirmation']);
	});
});

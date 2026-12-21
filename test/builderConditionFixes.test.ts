import { describe, expect, it } from 'vitest';
import { BaseResource, TextColumn, TextInput } from '../src';
import { evaluateFieldState } from '../src/validation/conditions';

/**
 * Found while documenting the 5.0 plan:
 * - `visible(fn)` / `enabled(fn)` stored a closure over `condition`; once serialized with
 *   `toString()` the closure's `condition` no longer exists, so the field state never worked
 *   (in the client nor on the server).
 * - `BaseResource.getLabel()` dropped the slug's last letter whatever it was.
 */
describe('visible(fn) and enabled(fn) serialize a working predicate', () => {
	const run = (source: string, data: Record<string, any>) => evaluateFieldState(source, { data });

	it('form field visible(fn): hidden exactly when the condition is false', () => {
		const json = TextInput.make('reason')
			.visible(({ get }: any) => get('status') === 'rejected')
			.toJSON() as any;
		expect(typeof json.hiddenFn).toBe('string');
		expect(run(json.hiddenFn, { status: 'rejected' })).toBe(false);
		expect(run(json.hiddenFn, { status: 'open' })).toBe(true);
	});

	it('form field enabled(fn): disabled exactly when the condition is false', () => {
		const json = TextInput.make('amount')
			.enabled(({ get }: any) => get('editable') === true)
			.toJSON() as any;
		expect(run(json.disabledFn, { editable: true })).toBe(false);
		expect(run(json.disabledFn, { editable: false })).toBe(true);
	});

	it('the negated predicate also works when called directly on the server', () => {
		const field = TextInput.make('reason').visible(({ get }: any) => get('status') === 'rejected') as any;
		expect(field._isHidden({ get: () => 'rejected' })).toBe(false);
		expect(field._isHidden({ get: () => 'open' })).toBe(true);
	});

	it('table columns: visible(fn) and enabled(fn) too', () => {
		const json = TextColumn.make('note')
			.visible(({ get }: any) => get('kind') === 'a')
			.enabled(({ get }: any) => get('kind') === 'b')
			.toJSON() as any;
		expect(run(json.hiddenFn, { kind: 'a' })).toBe(false);
		expect(run(json.hiddenFn, { kind: 'x' })).toBe(true);
		expect(run(json.disabledFn, { kind: 'b' })).toBe(false);
		expect(run(json.disabledFn, { kind: 'x' })).toBe(true);
	});
});

describe('BaseResource.getLabel()', () => {
	const label = (slug: string) =>
		class extends BaseResource {
			static slug = slug;
		}.getLabel();

	it.each([
		['users', 'User'],
		['staff', 'Staff'],
		['categories', 'Category'],
		['addresses', 'Address'],
		['person', 'Person'],
	])('%s → %s', (slug, expected) => {
		expect(label(slug)).toBe(expected);
	});

	it('an explicit label wins', () => {
		class R extends BaseResource {
			static slug = 'users';
			static label = 'Member';
		}
		expect(R.getLabel()).toBe('Member');
	});
});

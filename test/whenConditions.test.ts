import { describe, expect, it } from 'vitest';
import { FormBuilder, TextInput, when } from '../src';
import { evaluateFieldState } from '../src/validation/conditions';
import { SchemaValidator } from '../src/validators/SchemaValidator';

/**
 * Gamnoid (5.0.0, E0): a function condition (`.hidden(fn)`, `.disabled(fn)`, `.visible(fn)`)
 * is compiled in the browser with `new Function`, which a CSP without `'unsafe-eval'` refuses:
 * the field is then shown and enabled as if the condition were absent. `when` builds
 * declarative conditions the admin client interprets without running code, and the server
 * checks them the same way (a field the form showed locked keeps its stored value).
 */
describe('when: declarative conditions', () => {
	it('builds the condition tree the admin client interprets', () => {
		expect(when.field('status').eq('draft')).toEqual({ op: 'eq', field: 'status', value: 'draft' });
		expect(when.field('status').ne('draft')).toEqual({ op: 'ne', field: 'status', value: 'draft' });
		expect(when.field('kind').in(['a', 'b'])).toEqual({ op: 'in', field: 'kind', value: ['a', 'b'] });
		expect(when.field('kind').notIn(['a'])).toEqual({ op: 'nin', field: 'kind', value: ['a'] });
		expect(when.field('paid').filled()).toEqual({ op: 'truthy', field: 'paid' });
		expect(when.field('paid').blank()).toEqual({ op: 'falsy', field: 'paid' });
		expect(when.field('total').gt(10)).toEqual({ op: 'gt', field: 'total', value: 10 });
		expect(when.field('total').lte(10)).toEqual({ op: 'lte', field: 'total', value: 10 });
		expect(when.operation('view')).toEqual({ op: 'operation', value: 'view' });
		expect(when.operation('edit', 'view')).toEqual({
			any: [
				{ op: 'operation', value: 'edit' },
				{ op: 'operation', value: 'view' },
			],
		});
		expect(when.recordExists()).toEqual(when.operation('edit', 'view'));
		expect(when.not(when.operation('view'))).toEqual({ not: { op: 'operation', value: 'view' } });
		expect(when.all(when.field('a').filled(), when.field('b').blank())).toEqual({
			all: [
				{ op: 'truthy', field: 'a' },
				{ op: 'falsy', field: 'b' },
			],
		});
		expect(when.any(when.field('a').filled())).toEqual({ any: [{ op: 'truthy', field: 'a' }] });
	});

	it('refuses a field name or operation that is not a non-empty string', () => {
		expect(() => when.field('')).toThrow(/field/);
		expect(() => when.operation('delete' as never)).toThrow(/operation/);
		expect(() => when.operation()).toThrow(/operation/);
	});

	it('serializes as hiddenWhen / disabledWhen: no function source the browser must compile', () => {
		const hidden = TextInput.make('role').hidden(when.operation('view')).toJSON() as any;
		expect(hidden.hiddenWhen).toEqual({ op: 'operation', value: 'view' });
		expect(hidden.hiddenFn).toBeUndefined();
		expect(hidden.hidden).toBeUndefined();

		const visible = TextInput.make('role').visible(when.operation('view')).toJSON() as any;
		expect(visible.hiddenWhen).toEqual({ not: { op: 'operation', value: 'view' } });

		const disabled = TextInput.make('amount').disabled(when.field('status').eq('approved')).toJSON() as any;
		expect(disabled.disabledWhen).toEqual({ op: 'eq', field: 'status', value: 'approved' });
		expect(disabled.disabledFn).toBeUndefined();
		expect(disabled.disabled).toBeUndefined();

		const enabled = TextInput.make('amount').enabled(when.field('status').eq('open')).toJSON() as any;
		expect(enabled.disabledWhen).toEqual({ not: { op: 'eq', field: 'status', value: 'open' } });
	});

	it('the field is not hidden or disabled by itself on the server (as with a function)', () => {
		const field = TextInput.make('x').hidden(when.operation('view')).disabled(when.field('a').filled());
		expect(field.isHidden()).toBe(false);
		expect(field.isDisabled()).toBe(false);
	});

	it('the server evaluates a condition as the admin client does', () => {
		const state = (condition: unknown, data: Record<string, any>, operation?: 'create' | 'edit' | 'view') =>
			evaluateFieldState(condition, { data, operation });
		expect(state(when.field('status').eq('draft'), { status: 'draft' })).toBe(true);
		expect(state(when.field('status').eq('draft'), { status: 'open' })).toBe(false);
		expect(state(when.field('meta.kind').in(['a']), { meta: { kind: 'a' } })).toBe(true);
		expect(state(when.field('paid').filled(), { paid: 0 })).toBe(false);
		expect(state(when.field('total').gte(10), { total: 10 })).toBe(true);
		expect(state(when.operation('edit', 'view'), {}, 'edit')).toBe(true);
		expect(state(when.operation('edit', 'view'), {}, 'create')).toBe(false);
		expect(state(when.not(when.field('a').filled()), { a: '' })).toBe(true);
		expect(state(when.all(when.field('a').filled(), when.field('b').filled()), { a: 1 })).toBe(false);
		expect(state(when.any(when.field('a').filled(), when.field('b').filled()), { a: 1 })).toBe(true);
		// An unknown operator never locks (as in the client)
		expect(state({ op: 'regex', field: 'a', value: '.*' }, { a: 'x' })).toBe(false);
	});

	it('a field a condition locks keeps its stored value on update', () => {
		const schema = FormBuilder.make()
			.schema([
				TextInput.make('status'),
				TextInput.make('amount').disabled(when.field('status').eq('approved')),
				TextInput.make('note').hidden(when.operation('edit')),
			])
			.toJSON() as any;
		const data: Record<string, any> = { status: 'approved', amount: '999', note: 'changed' };
		SchemaValidator.dropLockedFields(schema, data, 'edit', { status: 'approved', amount: '10', note: 'old' });
		expect(data).toEqual({ status: 'approved' });

		const open: Record<string, any> = { status: 'open', amount: '20' };
		SchemaValidator.dropLockedFields(schema, open, 'create');
		expect(open).toEqual({ status: 'open', amount: '20' });
	});
});

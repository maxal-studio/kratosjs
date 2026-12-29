import { describe, expect, it } from 'vitest';
import {
	DateTimePicker,
	FormBuilder,
	Repeater,
	SchemaValidator,
	Section,
	TagsInput,
	TextInput,
	Toggle,
	when,
} from '../src';
import type { FormContext } from '../src';

// The server decides which fields of a Repeater's rows a request may set, as it does for the
// form's own fields: a locked one keeps the value of its stored row.

const form = (...schema: any[]) => FormBuilder.make().schema(schema).toJSON();
const update = (schema: any, data: any, existing: any) => SchemaValidator.validateUpdate(schema, data, existing);
const create = (schema: any, data: any) => SchemaValidator.validateCreate(schema, data);

describe('locked fields in Repeater rows', () => {
	const schema = form(
		Repeater.make('items').schema([
			TextInput.make('name').required(),
			TextInput.make('price').numeric().disabled(),
			TextInput.make('note').numeric().readOnly(),
			TextInput.make('cost').hidden(),
		]),
	);
	const a = { name: 'A', price: 10, note: 1, cost: 'x' };
	const b = { name: 'B', price: 5, note: 2, cost: 'y' };
	const save = (items: any[], stored: any = [a, b]) => update(schema, { items }, { items: stored }).items;

	it('drops them on create', () => {
		expect(create(schema, { items: [{ ...a }] }).items).toEqual([{ name: 'A' }]);
	});

	it('keeps the stored value on update', () => {
		expect(save([{ ...a, price: 1 }, b])).toEqual([a, b]);
		expect(save([{ name: 'A' }, b])).toEqual([a, b]);
	});

	it('lets open fields change', () => {
		expect(save([{ ...a, name: 'A2' }, b])).toEqual([{ ...a, name: 'A2' }, b]);
	});

	it('follows rows that are moved, deleted and added', () => {
		expect(save([b, a])).toEqual([b, a]);
		expect(save([b])).toEqual([b]);
		expect(save([{ name: 'N', price: 99 }, a, b])).toEqual([{ name: 'N' }, a, b]);
		expect(save([b, { name: 'N', price: 5 }])).toEqual([b, { name: 'N' }]);
		expect(save([{ ...b, name: 'B2' }, a])).toEqual([{ ...b, name: 'B2' }, a]);
	});

	it('gives a value of a stored row to one row only', () => {
		expect(save([b, { ...b, name: 'copy' }, { ...b, name: 'copy 2' }])).toEqual([
			b,
			{ name: 'copy' },
			{ name: 'copy 2' },
		]);
	});

	it('does not put the locked values of a removed row in a new one', () => {
		const rows = form(
			Repeater.make('items').schema([
				TextInput.make('name'),
				TextInput.make('qty'),
				TextInput.make('price').disabled(),
			]),
		);
		const stored = { items: [{ name: 'A', qty: '1', price: '10' }] };
		expect(update(rows, { items: [{ name: 'New', qty: '1' }] }, stored).items).toEqual([{ name: 'New', qty: '1' }]);
	});

	it('keeps every row its place when rows cannot be added', () => {
		const rows = form(
			Repeater.make('items')
				.addable(false)
				.schema([TextInput.make('name'), TextInput.make('price').disabled()]),
		);
		const stored = { items: [{ name: 'A', price: '10' }] };
		expect(update(rows, { items: [{ name: 'Z', price: '1' }] }, stored).items).toEqual([
			{ name: 'Z', price: '10' },
		]);
	});

	it('reads the conditions in the row, over the form around it', () => {
		const rows = form(
			TextInput.make('status'),
			Repeater.make('items').schema([
				TextInput.make('kind'),
				TextInput.make('byRow').disabled(when.field('kind').eq('fixed')),
				TextInput.make('byForm').disabled((ctx: FormContext) => ctx?.get?.('status') === 'closed'),
			]),
		);
		const row = (kind: string, value: string) => ({ kind, byRow: value, byForm: value });
		expect(
			update(
				rows,
				{ items: [row('fixed', 'new'), row('free', 'new')] },
				{ status: 'closed', items: [row('fixed', 'old'), row('free', 'old')] },
			).items,
		).toEqual([
			{ kind: 'fixed', byRow: 'old', byForm: 'old' },
			{ kind: 'free', byRow: 'new', byForm: 'old' },
		]);
	});

	it('does not let a row unlock itself', () => {
		const rows = form(
			Repeater.make('items').schema([
				TextInput.make('status').disabled(when.field('status').eq('paid')),
				TextInput.make('amount').disabled(when.field('status').eq('paid')),
			]),
		);
		const stored = { items: [{ status: 'paid', amount: '10' }] };
		expect(update(rows, { items: [{ status: 'open', amount: '10' }] }, stored).items).toEqual(stored.items);
		expect(update(rows, { items: [{ status: 'paid', amount: '1' }] }, stored).items).toEqual(stored.items);
	});

	it('works in a Repeater inside a Repeater, and in a section of a row', () => {
		const rows = form(
			Repeater.make('orders').schema([
				TextInput.make('no'),
				Section.make('s')
					.disabled()
					.schema([TextInput.make('total')]),
				Repeater.make('lines').schema([TextInput.make('sku'), TextInput.make('price').disabled()]),
			]),
		);
		const stored = { orders: [{ no: '1', total: '9', lines: [{ sku: 'a', price: '3' }] }] };
		const sent = { orders: [{ no: '1', total: '0', lines: [{ sku: 'a', price: '0' }] }] };
		expect(update(rows, sent, stored)).toEqual(stored);
	});

	it('keeps a locked field marked dehydrated(true), and never saves one marked false', () => {
		const rows = form(
			Repeater.make('items').schema([
				TextInput.make('name'),
				TextInput.make('sum').disabled().dehydrated(true),
				TextInput.make('hint').dehydrated(false),
			]),
		);
		const sent = { items: [{ name: 'A', sum: '3', hint: 'x' }] };
		expect(create(rows, sent).items).toEqual([{ name: 'A', sum: '3' }]);
		expect(update(rows, sent, { items: [{ name: 'A', sum: '1' }] }).items).toEqual([{ name: 'A', sum: '3' }]);
	});

	describe('finds the stored row', () => {
		const fields = (repeater = Repeater.make('items')) =>
			form(
				repeater.schema([
					TextInput.make('name'),
					TextInput.make('cur'),
					TextInput.make('kind'),
					TextInput.make('reason').hidden(when.field('kind').ne('refund')),
					TextInput.make('price').disabled(),
				]),
			);
		const x = { name: 'A', cur: 'EUR', kind: 'sale', price: '10' };
		const y = { name: 'B', cur: 'EUR', kind: 'sale', price: '5' };
		const edited = { ...y, kind: 'refund', reason: 'broken' };
		const save2 = (items: any[], schema2 = fields(), stored: any[] = [x, y]) =>
			update(schema2, { items }, { items: stored }).items;

		it('of an edit that shows another field, also after a delete or a move', () => {
			expect(save2([edited])).toEqual([edited]);
			expect(save2([edited, x])).toEqual([edited, x]);
			expect(save2([edited, x], fields(Repeater.make('items').addable(false)))).toEqual([edited, x]);
		});

		it('when only empty values are locked', () => {
			const schema2 = form(
				Repeater.make('items').schema([TextInput.make('name'), Toggle.make('approved').disabled()]),
			);
			const stored = [{ name: 'A', approved: false }];
			expect(save2([{ name: 'A2', approved: false }], schema2, stored)).toEqual([
				{ name: 'A2', approved: false },
			]);
		});

		it('when the browser sends an empty list or another number format', () => {
			const schema2 = form(
				Repeater.make('items').schema([
					TextInput.make('name'),
					TextInput.make('price').disabled(),
					Repeater.make('log')
						.disabled()
						.schema([TextInput.make('text')]),
				]),
			);
			const stored = [
				{ name: 'A', price: 10 },
				{ name: 'B', price: 5 },
			];
			const sent = [
				{ name: 'B2', price: '5.00', log: [] },
				{ name: 'A2', price: '10', log: [] },
			];
			expect(save2(sent, schema2, stored)).toEqual([
				{ name: 'B2', price: 5 },
				{ name: 'A2', price: 10 },
			]);
		});

		it('quickly in a long list', () => {
			const stored = Array.from({ length: 5000 }, (_, i) => ({ ...x, name: `n${i}`, price: String(i % 7) }));
			const start = performance.now();
			expect(save2([{ name: 'new', cur: 'EUR', kind: 'sale' }, ...stored], fields(), stored)).toHaveLength(5001);
			const changed = stored.map(row => ({ ...row, name: `${row.name}!` })).reverse();
			expect(save2(changed, fields(), stored).map((row: any) => row.price)).toEqual(
				changed.map(row => row.price),
			);
			expect(performance.now() - start).toBeLessThan(4000);
		});
	});

	it('does not check a value it put back', () => {
		const rows = form(
			Repeater.make('items').schema([
				TextInput.make('name'),
				DateTimePicker.make('day').disabled(),
				TextInput.make('code').hidden(),
				Repeater.make('log')
					.disabled()
					.schema([TextInput.make('sku').required()]),
			]),
		);
		const stored = { items: [{ name: 'A', day: new Date(0), code: 7, log: [{ sku: '' }] }] };
		const sent = { items: [{ name: 'A2', day: '1970-01-01T00:00:00.000Z', log: [{ sku: '' }] }] };
		expect(update(rows, sent, stored).items).toEqual([{ ...stored.items[0], name: 'A2' }]);
	});

	it('lets a row, or the form, set the value that locks it', () => {
		const status = () => TextInput.make('status').disabled(when.field('status').eq('paid'));
		expect(update(form(status()), { status: 'paid' }, { status: 'open' })).toEqual({ status: 'paid' });
		expect(update(form(status()), { status: 'open' }, { status: 'paid' })).toEqual({});
		const rows = form(Repeater.make('items').schema([status()]));
		expect(update(rows, { items: [{ status: 'paid' }] }, { items: [{ status: 'open' }] }).items).toEqual([
			{ status: 'paid' },
		]);
	});

	it('does not change the data it was given', () => {
		const sent = { items: [{ name: 'A', price: 1 }] };
		create(schema, sent);
		expect(sent).toEqual({ items: [{ name: 'A', price: 1 }] });
	});
});

describe('how many items a list may have', () => {
	const rows = (repeater: any) => form(repeater.schema([TextInput.make('name')]));
	const two = [{ name: 'A' }, { name: 'B' }];

	it('keeps minItems and maxItems', () => {
		const schema = rows(Repeater.make('items').minItems(1).maxItems(2));
		expect(() => create(schema, { items: [] })).toThrow('at least 1');
		expect(() => create(schema, { items: [...two, { name: 'C' }] })).toThrow('at most 2');
		expect(() => update(schema, { items: null }, { items: two })).toThrow('at least 1');
		expect(create(schema, { items: two }).items).toEqual(two);
		expect(update(schema, {}, { items: [] })).toEqual({});
	});

	it('saves a stored list that is already too long, but does not let it grow', () => {
		const schema = rows(Repeater.make('items').maxItems(1));
		expect(update(schema, { items: two }, { items: two }).items).toEqual(two);
		expect(() => update(schema, { items: [...two, { name: 'C' }] }, { items: two })).toThrow('at most 1');
	});

	it('keeps addable(false) and deletable(false)', () => {
		const schema = rows(Repeater.make('items').addable(false).deletable(false));
		expect(() => update(schema, { items: [...two, { name: 'C' }] }, { items: two })).toThrow(
			'No items can be added',
		);
		expect(() => update(schema, { items: [two[0]] }, { items: two })).toThrow('No items can be removed');
		expect(create(schema, { items: two }).items).toEqual(two);
	});

	it('puts another row in the place of one that cannot be deleted', () => {
		const schema = form(
			Repeater.make('items')
				.deletable(false)
				.schema([TextInput.make('name'), TextInput.make('price').disabled()]),
		);
		const stored = { items: [{ name: 'A', price: '10' }] };
		expect(update(schema, { items: [{ name: 'New' }] }, stored).items).toEqual([{ name: 'New', price: '10' }]);
	});

	it('keeps the limits of a Repeater inside a Repeater', () => {
		const schema = (inner: any) =>
			form(Repeater.make('items').schema([TextInput.make('name'), inner.schema([TextInput.make('sku')])]));
		const stored = { items: [{ name: 'A', lines: [{ sku: '1' }, { sku: '2' }] }] };
		const sent = (...skus: string[]) => ({ items: [{ name: 'A', lines: skus.map(sku => ({ sku })) }] });
		const fixed = schema(Repeater.make('lines').addable(false).deletable(false));
		expect(() => update(fixed, sent('1', '2', '3'), stored)).toThrow('No items can be added');
		expect(() => update(fixed, sent('1'), stored)).toThrow('No items can be removed');
		expect(update(schema(Repeater.make('lines').maxItems(1)), sent('1', '2'), stored)).toEqual(stored);
	});

	it('saves a stored list that is already too short', () => {
		const schema = rows(Repeater.make('items').minItems(1));
		expect(update(schema, { items: [] }, { items: [] })).toEqual({ items: [] });
		expect(create(form(TagsInput.make('tags').minItems(1)), { tags: null })).toEqual({ tags: null });
	});

	it('keeps the limits of a TagsInput', () => {
		const schema = form(TagsInput.make('tags').maxItems(1));
		expect(() => create(schema, { tags: ['a', 'b'] })).toThrow('at most 1');
	});
});

describe('fields that decide others', () => {
	it('a field that is not saved still shows another one', () => {
		const schema = form(
			Toggle.make('show').dehydrated(false),
			TextInput.make('name').hidden(when.field('show').ne(true)),
		);
		expect(create(schema, { show: true, name: 'x' })).toEqual({ name: 'x' });
		expect(create(schema, { show: false, name: 'x' })).toEqual({});
		expect(update(schema, { show: true, name: 'y' }, { name: 'x' })).toEqual({ name: 'y' });
	});

	it('a field that is not saved is not type-checked, but its rules run', () => {
		expect(create(form(TextInput.make('a').dehydrated(false)), { a: {} })).toEqual({});
		const password = form(
			TextInput.make('password').rule('confirmed'),
			TextInput.make('password_confirmation').dehydrated(false),
		);
		expect(create(password, { password: 'x', password_confirmation: 'x' })).toEqual({ password: 'x' });
		expect(() => create(password, { password: 'x', password_confirmation: 'y' })).toThrow();
	});

	it('a locked one does not', () => {
		const schema = form(
			Toggle.make('show').dehydrated(false).disabled(),
			TextInput.make('name').hidden(when.field('show').ne(true)),
		);
		expect(create(schema, { show: true, name: 'x' })).toEqual({});
	});

	it('a hidden or locked field is not required', () => {
		const schema = form(
			TextInput.make('kind'),
			TextInput.make('reason').required().hidden(when.field('kind').ne('refund')),
			TextInput.make('code').required().disabled(),
			Section.make('s')
				.hidden(when.field('kind').ne('refund'))
				.schema([TextInput.make('bank').required()]),
		);
		expect(create(schema, { kind: 'sale' })).toEqual({ kind: 'sale' });
		expect(() => create(schema, { kind: 'refund', bank: 'x' })).toThrow('"reason" is required');
		expect(() => create(schema, { kind: 'refund', reason: 'x' })).toThrow('"bank" is required');
	});

	it('a disabled field that is saved stays required', () => {
		const schema = form(TextInput.make('total').required().disabled().dehydrated(true));
		expect(() => create(schema, {})).toThrow('required');
	});

	it('a field hidden in a row is not required there', () => {
		const schema = form(
			Repeater.make('items').schema([
				TextInput.make('kind'),
				TextInput.make('reason').required().hidden(when.field('kind').ne('refund')),
			]),
		);
		expect(create(schema, { items: [{ kind: 'sale' }] }).items).toEqual([{ kind: 'sale' }]);
		expect(() => create(schema, { items: [{ kind: 'refund' }] })).toThrow('required');
	});
});

import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * A `dataFilter` hook may keep every row and take fields out of them, or blank a value (the
 * permissions plugin does). A relation's list used its answer only when it had fewer rows, so it
 * sent what the resource's own list did not: `extraFields` and loaded relations are no columns,
 * so nothing else removes them.
 */
const key = { type: 'integer', primary: true, autoincrement: true };
const Customer = new EntitySchema<any>({
	name: 'DfCustomer',
	properties: { id: key, name: { type: 'string' }, credit: { type: 'integer' } } as any,
});
const Order = new EntitySchema<any>({
	name: 'DfOrder',
	properties: {
		id: key,
		title: { type: 'string' },
		hint: { type: 'string' },
		meta: { type: 'json' },
		customer: { kind: 'm:1', entity: () => Customer },
	} as any,
});

class OrderResource extends BaseResource {
	static slug = 'orders';
	static entity = Order;
	static globallySearchableAttributes = ['title'];
	static recordTitleAttribute = ((row: any) => `${row.title}/${row.hint}`) as any;
	static form = () => FormBuilder.make().schema([TextInput.make('title')]);
	static table = () =>
		TableBuilder.make()
			.columns([TextColumn.make('title').searchable()])
			.extraFields(['hint', 'meta'])
			.populate([{ path: 'customer', select: 'name credit' }]);
}
class CustomerResource extends BaseResource {
	static slug = 'customers';
	static entity = Customer;
	static form = () => FormBuilder.make().schema([TextInput.make('name')]);
	static table = () => TableBuilder.make().columns([TextColumn.make('name')]);
	static relations = () => [{ name: 'orders', resource: OrderResource, foreignKey: 'customer' }] as any;
}

type Filter = (row: any) => any;
let filter: Filter;
let adapter: InMemoryHttpAdapter;

const post = async (path: string, body: unknown) => {
	const response = await fetch(`http://127.0.0.1:${adapter.getPort()}/kratosjs/api${path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	expect(response.status).toBe(200);
	return response.json() as any;
};
const own = () => post('/orders/list', {});
const related = () => post('/customers/1/relations/orders/list', {});

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	const panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Customer, Order], allowGlobalContext: true } as any,
			{ migrate: false, updateSchema: true },
		)
		.resources([OrderResource, CustomerResource]);
	panel.registerDataFilterHook(async (rows, slug) => (slug === 'orders' ? rows.map(filter).filter(Boolean) : rows));
	await panel.start(0);
	const em = panel.getOrm().em.fork();
	const customer = em.create(Customer, { name: 'Ann', credit: 7 });
	for (const title of ['One', 'Two']) em.create(Order, { title, hint: 'secret', meta: { open: 1 }, customer });
	await em.flush();
});
afterAll(() => adapter.close());
beforeEach(() => {
	filter = row => row;
});

describe("a relation's list and the resource's own list answer the same rows", () => {
	it('whole, when the hook changes nothing', async () => {
		const { data, totalIsApproximate } = await related();
		expect(data).toEqual((await own()).data);
		expect(data[0]).toMatchObject({ title: 'One', hint: 'secret', meta: { open: 1 }, customer: { credit: 7 } });
		expect(totalIsApproximate).toBeUndefined();
	});

	it('when the hook takes fields out of them', async () => {
		filter = ({ hint, meta, customer, ...row }) => row;
		const { data, totalIsApproximate } = await related();
		expect(data).toEqual((await own()).data);
		expect(Object.keys(data[0]).filter(name => name !== '_id')).toEqual(expect.arrayContaining(['id', 'title']));
		expect(JSON.stringify(data)).not.toMatch(/secret|open|credit/);
		expect(totalIsApproximate).toBeUndefined();
	});

	it('when it blanks a value', async () => {
		filter = row => ({ ...row, hint: null, title: '-' });
		const { data } = await related();
		expect(data).toEqual((await own()).data);
		expect(data.map((row: any) => [row.title, row.hint])).toEqual([
			['-', null],
			['-', null],
		]);
	});

	it('when it removes a row too', async () => {
		filter = ({ hint, ...row }) => (row.title === 'One' ? row : null);
		const answer = await related();
		expect(answer.data).toEqual((await own()).data);
		expect(answer.data).toHaveLength(1);
		expect(answer.data[0].hint).toBeUndefined();
		expect(answer.totalIsApproximate).toBe(true);
	});
});

it('global search makes no title from a field that the hook takes out', async () => {
	const found = async () => (await post('/global-search', { query: 'One' })).orders.results;
	expect((await found())[0].title).toBe('One/secret');
	filter = ({ hint, ...row }) => row;
	expect(JSON.stringify(await found())).not.toMatch(/secret/);
	expect((await found())[0].title).toBe('One/undefined');
});

import { BigIntType, EntitySchema } from '@mikro-orm/core';
import { MySqlDriver } from '@mikro-orm/mysql';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	Action,
	BaseResource,
	FormBuilder,
	Panel,
	Repeater,
	SelectInput,
	TableBuilder,
	TextColumn,
	TextInput,
} from '../src';
import { MikroOrmAdapter } from '../src/adapters/database/MikroOrmAdapter';
import { joinKeyParts, splitKeyParts } from '../src/adapters/database/recordKeys';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * Gamnoid #68: the page sends an empty field as "" and a number as text. PostgreSQL refused both
 * with a driver error (a 500); SQLite stores any text and hid it. Gamnoid #64: the rows of an
 * entity with a composite key had no key, and the page sent their position.
 */
const free = (type: string, more = {}) => ({ type, nullable: true, ...more });
const key = { type: 'integer', primary: true, autoincrement: true };
const Studio = new EntitySchema<any>({ name: 'CvStudio', properties: { id: key, name: free('string') } as any });
const Game = new EntitySchema<any>({
	name: 'CvGame',
	properties: {
		id: key,
		title: free('string', { length: 20 }),
		sortOrder: free('integer'),
		price: free('decimal'),
		plays: free('bigint'),
		rating: free('double'),
		stock: { type: 'integer', default: 5 },
		shelf: { type: 'integer' },
		at: free('datetime'),
		day: free('date'),
		time: free('time'),
		ref: free('uuid'),
		state: { enum: true, items: ['draft', 'live'], type: 'string', nullable: true },
		open: free('boolean'),
		code: free('string', { unique: true }),
		studio: { kind: 'm:1', entity: () => Studio, nullable: true, deleteRule: 'restrict' },
	} as any,
});
const Seat = new EntitySchema<any>({
	name: 'CvSeat',
	properties: {
		studio: { kind: 'm:1', entity: () => Studio, primary: true },
		row: { type: 'string', length: 20, primary: true },
		note: free('string'),
	} as any,
});
const Zip = new EntitySchema<any>({
	name: 'CvAddress',
	embeddable: true,
	properties: { street: free('string'), zip: free('integer') } as any,
});
const Line = new EntitySchema<any>({
	name: 'CvLine',
	properties: {
		id: key,
		qty: free('integer'),
		sku: free('string', { unique: true }),
		order: { kind: 'm:1', entity: () => Order },
	} as any,
});
const Order: EntitySchema<any> = new EntitySchema<any>({
	name: 'CvOrder',
	uniques: [{ properties: ['tenant', 'slug'] as any }],
	hooks: { beforeCreate: [({ entity }: any) => void (entity.own ??= 42)] },
	properties: {
		id: key,
		tenant: free('integer'),
		slug: free('string'),
		views: { type: new BigIntType('number'), nullable: true },
		own: { type: 'integer' },
		address: { kind: 'embedded', entity: () => Zip, nullable: true },
		lines: { kind: '1:m', entity: () => Line, mappedBy: 'order' },
		seat: { kind: 'm:1', entity: () => Seat, nullable: true },
		makers: { kind: 'm:n', entity: () => Studio, owner: true },
	} as any,
});
const Booking = new EntitySchema<any>({
	name: 'CvBooking',
	properties: {
		seat: { kind: 'm:1', entity: () => Seat, primary: true },
		nr: { type: 'integer', primary: true },
		guest: free('string'),
	} as any,
});
const Country = new EntitySchema<any>({
	name: 'CvCountry',
	properties: { code: { type: 'string', length: 3, primary: true }, name: free('string') } as any,
});
const entities = [Booking, Line, Order, Seat, Game, Country, Studio];

const text = ['title', 'sortOrder', 'price', 'plays', 'rating', 'stock', 'shelf', 'at', 'day', 'time', 'ref'];
let filled: number | undefined;
const seen: Record<string, any>[] = [];
const acted: string[] = [];

class StudioResource extends BaseResource {
	static slug = 'studios';
	static entity = Studio;
	static form = () => FormBuilder.make().schema([TextInput.make('name')]);
	static table = () => TableBuilder.make().columns([TextColumn.make('name')]);
}
class GameResource extends BaseResource {
	static slug = 'games';
	static entity = Game;
	static form = () =>
		FormBuilder.make().schema([
			...text.map(name =>
				name === 'sortOrder' ? TextInput.make(name).label('Sort order') : TextInput.make(name),
			),
			...['state', 'open', 'code'].map(name => TextInput.make(name)),
			SelectInput.make('studio').relationship('studio', 'name', 'studios'),
		]);
	static table = () => TableBuilder.make().columns([TextColumn.make('title')]);
	static hooks = () => ({
		beforeCreate: [
			(ctx: any) => {
				seen.push({ ...ctx.input.data[0] });
				if (filled !== undefined) ctx.input.data[0].shelf ??= filled;
			},
		],
	});
}
class SeatResource extends BaseResource {
	static slug = 'seats';
	static entity = Seat;
	static form = () => FormBuilder.make().schema([TextInput.make('note')]);
	static table = () =>
		TableBuilder.make()
			.columns([TextColumn.make('row'), TextColumn.make('note')])
			.actions([Action.make('check')]);
	static actions = () => ({
		check: async ({ records }: any) => {
			acted.push(...records.map((record: any) => record.note));
			return { success: true };
		},
	});
}

const plain = (slug: string, entity: any, fields: any[]) =>
	class extends BaseResource {
		static slug = slug;
		static entity = entity;
		static form = () => FormBuilder.make().schema(fields);
		static table = () => TableBuilder.make().columns([TextColumn.make(fields[0].getName())]);
	};
const inputs = (...names: string[]) => names.map(name => TextInput.make(name));
const OrderResource = plain('orders', Order, [
	...inputs('slug', 'tenant', 'views', 'own'),
	...inputs('seat'),
	SelectInput.make('makers').multiple().relationship('makers', 'name', 'studios'),
	Repeater.make('lines').schema(inputs('qty', 'sku')),
]);
class WrittenByHand extends OrderResource {
	static slug = 'by-hand';
	static handlers = {
		create: async ({ em, data }: any) => {
			if (data.slug === 'query') await em.execute(`select * from cv_order where nothing = 1`);
			em.create(Country, { code: 'dup' });
			await em.flush();
		},
	};
}

const databases: [string, object | undefined][] = [
	['SQLite', { driver: SqliteDriver, dbName: ':memory:' }],
	[
		'PostgreSQL',
		process.env.TEST_POSTGRES_URL && { driver: PostgreSqlDriver, clientUrl: process.env.TEST_POSTGRES_URL },
	],
	['MySQL', process.env.TEST_MYSQL_URL && { driver: MySqlDriver, clientUrl: process.env.TEST_MYSQL_URL }],
] as any;

describe.each(databases)('%s', (database, options) => {
	if (!options) return void it.skip(`needs TEST_${database.toUpperCase().replace('SQL', '')}SQL_URL`, () => {});
	const isPostgres = database === 'PostgreSQL';
	const adapter = new InMemoryHttpAdapter();
	let panel: Panel;
	const call = async (path: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${adapter.getPort()}/kratosjs/api${path}`, {
			method: body === undefined ? 'GET' : 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		return { status: res.status, body: await res.json() };
	};
	const dropTables = async () => {
		const connection = panel.getEm().getConnection() as any;
		const tables = entities.map(entity => panel.getOrm().getMetadata().get(entity).tableName);
		for (const table of ['cv_order_makers', ...tables]) await connection.execute(`drop table if exists ${table}`);
	};

	beforeAll(async () => {
		panel = Panel.make('admin')
			.httpAdapter(adapter)
			.adminClient(false)
			.orm({ ...options, entities: [Zip, ...entities], allowGlobalContext: true } as any, {
				migrate: false,
				updateSchema: true,
			})
			.resources([
				...[StudioResource, GameResource, SeatResource, OrderResource, WrittenByHand],
				plain('bookings', Booking, inputs('guest', 'seat', 'nr')),
				plain('countries', Country, inputs('code', 'name')),
			]);
		await panel.start(0);
		const em = panel.getEm().fork();
		const [one, two] = ['S', 'T'].map(name => em.create(Studio, { name }));
		await em.flush();
		em.create(Seat, { studio: one, row: 'a~1', note: 'first' });
		em.create(Seat, { studio: one, row: 'b!', note: 'second' });
		em.create(Seat, { studio: two, row: 'a~1', note: 'third' });
		await em.flush();
	}, 60_000);
	afterAll(async () => {
		await dropTables();
		await adapter.close();
	});

	const blank = Object.fromEntries([...text, 'state', 'open', 'code', 'studio'].map(name => [name, '']));

	it('a form with every field left empty is saved, and again without a change', async () => {
		seen.length = 0;
		const created = await call('/games', { ...blank, shelf: '1' });
		expect(created).toMatchObject({ status: 201 });
		const { data } = created.body;
		expect(data).toMatchObject({ title: '', stock: 5, shelf: 1 });
		for (const name of ['sortOrder', 'price', 'plays', 'rating', 'at', 'day', 'time', 'ref', 'state', 'open']) {
			expect(data[name], name).toBeNull();
		}
		expect(data.studio).toBeNull();
		// The hooks saw what is saved, not the form's text
		expect(seen[0]).toMatchObject({ sortOrder: null, shelf: 1, studio: null });
		expect(seen[0]).not.toHaveProperty('stock');

		const again = await call(`/games/update/${data.id}`, { ...blank, stock: '5', shelf: '1' });
		expect(again).toMatchObject({ status: 200, body: { data: { sortOrder: null, studio: null } } });
		// Two records may leave a unique field empty
		expect(await call('/games', { shelf: '1', code: '' })).toMatchObject({ status: 201 });
	});

	it('text of a number is a number, when creating and when updating', async () => {
		// (SQLite's driver reads whole numbers as JavaScript numbers)
		const [plays, more] = database === 'SQLite' ? ['7', '8'] : ['9007199254740993', '9007199254740995'];
		const sent = { sortOrder: '7', price: '12', plays, rating: '1.5', studio: '1', shelf: ' 2 ' };
		const created = await call('/games', sent);
		expect(created.status).toBe(201);
		const { id } = created.body.data;
		const changed = await call(`/games/update/${id}`, { ...sent, sortOrder: '8', plays: more });
		expect(changed.status).toBe(200);
		const [row] = await panel.getEm().fork().find(Game, { id });
		expect({ order: row.sortOrder, shelf: row.shelf, rating: row.rating, studio: row.studio.id }).toEqual({
			order: 8,
			shelf: 2,
			rating: 1.5,
			studio: 1,
		});
		expect(String(row.plays)).toBe(more);
		expect(Number(row.price)).toBe(12);
	});

	it.each([
		['sortOrder', 'x', 'numeric'],
		['price', '1,5', 'numeric'],
		['plays', '1.5', 'integer'],
		['at', 'soon', 'type'],
		['day', '7', 'type'],
		['time', '7', 'invalid'],
		['state', 'gone', 'invalid_option'],
		['studio', 'x', 'invalid_option'],
	])('%s: %j answers 400 with the name of the field', async (field, value, rule) => {
		const refused = { status: 400, body: { field, rule } };
		expect(await call('/games', { shelf: '1', [field]: value })).toMatchObject(refused);
		const { id } = (await call('/games', { shelf: '1' })).body.data;
		expect(await call(`/games/update/${id}`, { [field]: value })).toMatchObject(refused);
	});

	it("the message uses the field's label", async () => {
		const { body } = await call('/games', { shelf: '1', sortOrder: 'x' });
		expect(body).toMatchObject({ field: 'sortOrder', params: { label: 'Sort order' } });
		expect(body.message).toBe('Field "Sort order" must be numeric');
	});

	it('a required column left empty answers 400, unless a hook fills it', async () => {
		const refused = { status: 400, body: { field: 'shelf', rule: 'required' } };
		expect(await call('/games', { title: 'a', shelf: '' })).toMatchObject(refused);
		expect(await call('/games', { title: 'a' })).toMatchObject(refused);
		const { id } = (await call('/games', { shelf: '1' })).body.data;
		expect(await call(`/games/update/${id}`, { shelf: '' })).toMatchObject(refused);
		filled = 9;
		expect(await call('/games', { shelf: '' })).toMatchObject({ status: 201, body: { data: { shelf: 9 } } });
		filled = undefined;
	});

	it('a value that is taken, and a record that is still used', async () => {
		const first = await call('/games', { shelf: '1', code: 'one', studio: '2' });
		expect(first.status).toBe(201);
		const taken = await call('/games', { shelf: '1', code: 'one' });
		expect(taken).toMatchObject({ status: 400, body: { field: 'code', rule: 'unique' } });
		const used = await call('/studios/bulk-delete', { ids: ['2'] });
		expect(used).toMatchObject({ status: 409, body: { code: 'record_in_use' } });
	});

	it.runIf(database !== 'SQLite')('what only this database refuses', async () => {
		const gone = await call('/games', { shelf: '1', studio: '999' });
		expect(gone).toMatchObject({ status: 400, body: { field: 'studio', rule: 'gone' } });
		const long = await call('/games', { shelf: '1', title: 'x'.repeat(21) });
		expect(long).toMatchObject({ status: 400, body: { field: 'title', rule: 'max' } });
		const large = await call('/games', { shelf: '99999999999' });
		expect(large.status).toBe(400);
		if (!isPostgres) return;
		expect(await call('/games', { shelf: '1.5' })).toMatchObject({ status: 400, body: { rule: 'integer' } });
		expect(await call('/games', { shelf: '1', ref: 'x' })).toMatchObject({ status: 400, body: { rule: 'uuid' } });
	});

	describe('a value the column cannot take, or that something else decides', () => {
		const adapterOf = (slug: string) => panel.getResource(slug)!.adapter as MikroOrmAdapter;
		const saved = async (body: any) => {
			const { status, body: answer } = await call('/orders', body);
			expect(status, JSON.stringify(answer)).toBe(201);
			return answer.data;
		};

		it('a bigint kept as a number', async () => {
			const { id, views } = await saved({ views: '7' });
			expect(views).toBe(7);
			expect(await call(`/orders/update/${id}`, { views: '8' })).toMatchObject({ body: { data: { views: 8 } } });
			const refused = { field: 'views', rule: 'integer' };
			await expect(adapterOf('orders').create({ views: 7.5 })).rejects.toMatchObject(refused);
			await expect(adapterOf('games').create({ plays: 7.5 })).rejects.toMatchObject({ field: 'plays' });
		});

		it("an empty required value is left to the entity's own hook", async () => {
			expect(await saved({ own: '' })).toMatchObject({ own: 42 });
			expect(await saved({})).toMatchObject({ own: 42 });
		});

		it('half a key is no key', async () => {
			for (const studio of ['1.5', 1.5]) {
				const refused = await call('/games', { shelf: '1', studio });
				expect(refused).toMatchObject({ status: 400, body: { field: 'studio' } });
			}
			if (isPostgres) expect(await call('/games', { shelf: 1.5 })).toMatchObject({ status: 400 });
		});

		it('a related record that is gone, also of a list', async () => {
			const gone = { status: 400, body: { rule: 'gone' } };
			expect(await call('/games', { shelf: '1', studio: '999' })).toMatchObject(gone);
			const { id } = (await call('/games', { shelf: '1' })).body.data;
			const changed = await call(`/games/update/${id}`, { studio: '999' });
			expect(changed).toMatchObject({ ...gone, body: { field: 'studio' } });
			expect(await call('/orders', { makers: [999] })).toMatchObject({ ...gone, body: { field: 'makers' } });
		});

		it('a taken key, and a taken pair', async () => {
			expect((await call('/countries', { code: 'al' })).status).toBe(201);
			const again = await call('/countries', { code: 'al' });
			expect(again).toMatchObject({ status: 400, body: { field: 'code', rule: 'unique' } });
			await saved({ tenant: '1', slug: 'a' });
			const pair = await call('/orders', { tenant: '1', slug: 'a' });
			expect(pair).toMatchObject({ status: 400, body: { field: 'tenant', rule: 'unique' } });
		});

		it('embedded objects and nested rows are converted too, and refused by their own field', async () => {
			const lines = [
				{ qty: '', sku: '' },
				{ qty: '3', sku: 'x' },
			];
			const { id } = await saved({ lines });
			const orders = adapterOf('orders');
			const { address } = await orders.update(id, { address: { street: 'S', zip: '' } });
			expect(address).toMatchObject({ street: 'S', zip: null });
			const rows = await panel
				.getEm()
				.fork()
				.find(Line, { order: id }, { orderBy: { id: 'asc' } });
			expect(rows.map(row => [row.qty, row.sku])).toEqual([
				[null, null],
				[3, 'x'],
			]);
			const refused = { field: 'zip', rule: 'numeric' };
			await expect(orders.update(id, { address: { zip: 'x' } })).rejects.toMatchObject(refused);
			const taken = await call('/orders', { lines: [{ sku: 'x' }] });
			expect(taken).toMatchObject({ status: 400, body: { field: 'sku', rule: 'unique' } });
		});

		it("a fault in the app's own handler stays one", async () => {
			// (both answered as if the form were wrong)
			await call('/countries', { code: 'dup' });
			expect((await call('/by-hand', { slug: 'other' })).status).toBe(500);
			expect((await call('/by-hand', { slug: 'query' })).status).toBe(500);
			const explain = (code: string) =>
				adapterOf('orders').explainError({ name: 'DriverException', code }, 'save', {});
			expect(explain('22P02')).toMatchObject({ rule: 'refused', cause: { code: '22P02' } });
			expect(explain('22012')).toMatchObject({ name: 'DriverException' });
		});
	});

	describe('a composite key', () => {
		it('a relation to such a record is saved by its key', async () => {
			const created = await call('/orders', { seat: '1~b!!' });
			expect(created).toMatchObject({ status: 201, body: { data: { seat: { row: 'b!' } } } });
			const changed = await call(`/orders/update/${created.body.data.id}`, { seat: '2~a!t1' });
			expect(changed).toMatchObject({ status: 200, body: { data: { seat: { row: 'a~1' } } } });
			for (const seat of ['1', '1~', 'x~b!!']) {
				expect(await call('/orders', { seat })).toMatchObject({ status: 400, body: { field: 'seat' } });
			}
			await call(`/orders/update/${created.body.data.id}`, { seat: '' });
		});

		it('a key made of such a relation holds all of it', async () => {
			for (const [seat, guest] of [
				['1~a!t1', 'Ann'],
				['1~b!!', 'Bo'],
			]) {
				expect((await call('/bookings', { seat, nr: '1', guest })).status).toBe(201);
			}
			const list = async () => (await call('/bookings/list', { sort: 'guest' })).body.data;
			expect((await list()).map((row: any) => row.__key)).toEqual(['1~a!t1~1', '1~b!!~1']);
			expect((await call('/bookings/1~b!!~1')).body.data).toMatchObject({ guest: 'Bo' });
			expect((await call('/bookings/update/1~b!!~1', { guest: 'Cy' })).status).toBe(200);
			expect((await list()).map((row: any) => row.guest)).toEqual(['Ann', 'Cy']);
			for (const { __key } of await list()) {
				expect((await call('/bookings/bulk-delete', { ids: [__key] })).status).toBe(200);
			}
			expect(await list()).toEqual([]);
		});

		const rows = async () => (await call('/seats/list', { sort: 'note' })).body.data as any[];

		it('each row carries its whole key, which opens, changes and acts on that record only', async () => {
			const list = await rows();
			expect(list.map(row => [row.note, row.__key])).toEqual([
				['first', '1~a!t1'],
				['second', '1~b!!'],
				['third', '2~a!t1'],
			]);
			expect((await call(`/seats/${list[2].__key}`)).body.data).toMatchObject({ note: 'third' });
			expect(await call(`/seats/update/${list[0].__key}`, { note: 'changed' })).toMatchObject({ status: 200 });
			expect((await rows()).map(row => row.note).sort()).toEqual(['changed', 'second', 'third']);
			acted.length = 0;
			await call('/seats/actions', { action: 'check', data: { recordIds: [list[1].__key, list[2].__key] } });
			expect(acted).toEqual(['second', 'third']);
			// The page asks for records it knows by their keys
			const known = await call('/seats/list', { filters: { id: [list[1].__key] } });
			expect(known.body.data.map((row: any) => row.note)).toEqual(['second']);
		});

		it('a position, or a part of the key, names no record', async () => {
			for (const wrong of ['0', '1', 'a!t1', '1~', '1~zz', 'x~a!t1']) {
				expect((await call(`/seats/${wrong}`)).status, wrong).toBe(404);
			}
			expect((await call('/seats/actions', { action: 'check', data: { recordIds: [0] } })).status).toBe(404);
		});

		it('is deleted by its whole key', async () => {
			expect((await call('/seats/bulk-delete', { ids: ['1~a!t1'] })).status).toBe(200);
			expect((await rows()).map(row => row.__key)).toEqual(['1~b!!', '2~a!t1']);
		});
	});
});

it('two keys never share a text', () => {
	const keys = [
		['a~b', 'c'],
		['a', 'b~c'],
		['a!', '~c'],
		['a!t', 'c'],
		['a', 'c'],
	];
	const texts = keys.map(parts => joinKeyParts(parts)!);
	expect(new Set(texts).size).toBe(keys.length);
	expect(texts.map(text => splitKeyParts(text, 2))).toEqual(keys);
	expect(joinKeyParts(['a', null])).toBeUndefined();
	expect(splitKeyParts('a!x~b', 2)).toBeUndefined();
	expect(splitKeyParts(7, 2)).toBeUndefined();
});

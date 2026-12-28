import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Action, BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * A row's stored key and what formatters see (Gamnoid, 5.1.1): a formatter on the `id` column
 * put its text into `row.id`, which the page sends back with the row's buttons; and formatters
 * got only the fields some column shows, unless `extraFields` also sent them to the browser.
 */
const Booking = new EntitySchema<any>({
	name: 'Booking',
	properties: {
		id: { type: 'string', primary: true },
		title: { type: 'string' },
		gross: { type: 'number' },
		tax: { type: 'number' },
		notes: { type: 'text', nullable: true },
	} as any,
});

/** A key that is not called `id`. */
const Country = new EntitySchema<any>({
	name: 'Country',
	properties: {
		code: { type: 'string', primary: true },
		title: { type: 'string' },
		cities: { kind: '1:m', entity: () => City, mappedBy: 'country' },
	} as any,
});

const City = new EntitySchema<any>({
	name: 'City',
	properties: {
		id: { type: 'string', primary: true },
		name: { type: 'string' },
		people: { type: 'number' },
		country: { kind: 'm:1', entity: () => Country },
	} as any,
});

/** A key of two parts: its first part alone would name other records too. */
const Membership = new EntitySchema<any>({
	name: 'Membership',
	properties: {
		team: { type: 'string', primary: true },
		person: { type: 'string', primary: true },
		title: { type: 'string' },
	} as any,
});

const form = () => FormBuilder.make().schema([TextInput.make('title')]);
const seen: any[] = [];

class BookingResource extends BaseResource {
	static slug = 'bookings';
	static entity = Booking;
	static form = form;
	static table() {
		return TableBuilder.make()
			.columns([
				TextColumn.make('id').formatStateUsing(v => `No. ${String(v).toUpperCase()}`),
				TextColumn.make('lines').formatStatesUsing(
					rows => new Map(rows.map(r => [r._id, `lines of ${r._id}`])),
				),
				TextColumn.make('shown').formatStatesUsing(rows => new Map(rows.map(r => [r.id, `shown ${r.id}`]))),
				TextColumn.make('sum')
					.needs('gross', 'tax')
					.formatStateUsing((_v, row) => {
						seen.push({ ...row });
						return `${row.gross} incl. ${row.tax}`;
					}),
			])
			.actions([Action.make('mark').action(async () => ({ message: 'ok' }))]);
	}
}

class CityResource extends BaseResource {
	static slug = 'cities';
	static entity = City;
	static form = () => FormBuilder.make().schema([TextInput.make('name')]);
	static table() {
		return TableBuilder.make().columns([
			TextColumn.make('id').formatStateUsing(v => `City ${v}`),
			TextColumn.make('name')
				.needs('people')
				.formatStateUsing((v, row) => `${v}, ${row.people}`),
		]);
	}
}

class MembershipResource extends BaseResource {
	static slug = 'memberships';
	static entity = Membership;
	static form = form;
	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
}

class CountryResource extends BaseResource {
	static slug = 'countries';
	static entity = Country;
	static form = form;
	static recordTitleAttribute = 'title';
	static globallySearchableAttributes = ['title'];
	static relations() {
		return [{ name: 'cities', resource: CityResource, localKey: 'code', foreignKey: 'country' }] as any;
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
}

/** The same rows, with the formatter on `_id` instead (how a MongoDB app names the column). */
class UnderscoreResource extends BaseResource {
	static slug = 'underscores';
	static entity = Booking;
	static form = form;
	static table() {
		return TableBuilder.make().columns([TextColumn.make('_id').formatStateUsing(v => `No. ${v}`)]);
	}
}

const queries: string[] = [];
let panel: Panel;
let baseUrl: string;

const post = async (path: string, body: unknown = {}) => {
	const res = await fetch(`${baseUrl}${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
	return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
	const adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{
				driver: SqliteDriver,
				dbName: ':memory:',
				entities: [Booking, Country, City, Membership],
				allowGlobalContext: true,
				debug: ['query'],
				// eslint-disable-next-line no-control-regex
				logger: (message: string) => queries.push(message.replace(/\x1B\[[0-9;]*m/g, '')),
			},
			{ migrate: false, updateSchema: true },
		)
		.resources([BookingResource, CountryResource, CityResource, MembershipResource, UnderscoreResource]);
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const em = panel.getOrm().em.fork();
	em.create(Booking, { id: 'b-1', title: 'One', gross: 120, tax: 20, notes: 'x' });
	em.create(Booking, { id: 'b-2', title: 'Two', gross: 60, tax: 10, notes: 'y' });
	const al = em.create(Country, { code: 'al', title: 'Albania' });
	em.create(City, { id: 'tr', name: 'Tirana', people: 500, country: al });
	em.create(Membership, { team: 'red', person: 'ann', title: 'Lead' });
	await em.flush();
});
afterAll(() => panel.stop({ closeDatabase: true }));
beforeEach(() => {
	queries.length = 0;
	seen.length = 0;
});

describe('the stored key of a formatted row', () => {
	it('is in the row beside the formatted id, and the row action takes it', async () => {
		const { body } = await post('/bookings/list');
		expect(body.data.map((r: any) => [r.id, r.__key])).toEqual([
			['No. B-1', 'b-1'],
			['No. B-2', 'b-2'],
		]);
		const done = await post('/bookings/actions', {
			action: 'mark',
			data: { recordIds: [body.data[0].__key] },
		});
		expect(done.status).toBe(200);
	});

	it('is there when the formatter is on `_id`', async () => {
		const { body } = await post('/underscores/list');
		expect(body.data[0]).toMatchObject({ _id: 'No. b-1', id: 'b-1', __key: 'b-1' });
	});

	it('is there for a primary key of another name', async () => {
		const { body } = await post('/countries/list');
		expect(body.data).toEqual([{ title: 'Albania', __key: 'al' }]);
	});

	it('a relation table answers the same way', async () => {
		const { body } = await post('/countries/al/relations/cities/list');
		expect(body.data).toEqual([{ id: 'City tr', _id: 'tr', name: 'Tirana, 500', __key: 'tr' }]);
	});

	it('global search opens a record whose key has another name', async () => {
		const { body } = await post('/global-search', { query: 'alban' });
		expect(body.countries.results[0]).toMatchObject({ _id: 'al', title: 'Albania' });
	});

	it('a row whose `id` is untouched, or whose key has two parts, carries none', async () => {
		expect((await post('/memberships/list')).body.data).toEqual([{ title: 'Lead' }]);
	});

	it('a Map of a later column may use the stored key or the shown id', async () => {
		const { body } = await post('/bookings/list');
		expect(body.data[0]).toMatchObject({ lines: 'lines of b-1', shown: 'shown No. B-1' });
	});
});

describe('needs()', () => {
	it('loads the fields for the formatter and sends none of them', async () => {
		const { body } = await post('/bookings/list');
		expect(body.data.map((r: any) => r.sum)).toEqual(['120 incl. 20', '60 incl. 10']);
		expect(body.data[0]).not.toHaveProperty('gross');
		expect(body.data[0]).not.toHaveProperty('tax');
		expect(seen[0]).toMatchObject({ gross: 120, tax: 20 });
		// Only what is named: no `select *`
		const select = queries.find(q => /select .*booking/i.test(q))!;
		expect(select).toMatch(/gross/);
		expect(select).not.toMatch(/notes/);
	});

	it('does not tell the browser which fields those are', async () => {
		const schema = await (await fetch(`${baseUrl}/bookings/schema/table`)).text();
		expect(schema).toContain('"sum"');
		expect(schema).not.toMatch(/gross|tax/);
	});

	it('adds up over calls', () => {
		expect(TextColumn.make('x').needs('a').needs('b', 'a').getNeeds()).toEqual(['a', 'b']);
	});
});

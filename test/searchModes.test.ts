import { EntitySchema, MikroORM } from '@mikro-orm/core';
import { MongoDriver } from '@mikro-orm/mongodb';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, TableBuilder, TextColumn, TextInput, type ResourceHooks } from '../src';
import { MikroOrmAdapter, searchFragment } from '../src/adapters/database/MikroOrmAdapter';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #17: search was a substring `$like` only. SQLite has no default LIKE escape
 * character (an escaped `%`/`_` term matched nothing), `$like` is case-sensitive on
 * PostgreSQL, there was no exact mode, no way to make a list answer nothing until a search
 * is given, and no way to keep a resource out of global search.
 */

describe('the SQL search fragments per dialect', () => {
	it('sqlite, mysql and mariadb: LIKE ? ESCAPE, the term escaped', () => {
		for (const dialect of ['sqlite', 'mysql'] as const) {
			expect(searchFragment(dialect, 'contains', '50%_off!')).toEqual({
				sql: "?? like ? escape '!'",
				pattern: '%50!%!_off!!%',
			});
		}
		expect(searchFragment('sqlite', 'prefix', 'ab')).toEqual({ sql: "?? like ? escape '!'", pattern: 'ab%' });
	});

	it('postgresql: ILIKE ? ESCAPE (case-insensitive)', () => {
		expect(searchFragment('postgresql', 'contains', 'Ab')).toEqual({
			sql: "?? ilike ? escape '!'",
			pattern: '%Ab%',
		});
		expect(searchFragment('postgresql', 'prefix', 'a_')).toEqual({ sql: "?? ilike ? escape '!'", pattern: 'a!_%' });
	});
});

const Account = new EntitySchema<any>({
	name: 'Account',
	properties: {
		_id: { type: 'ObjectId', primary: true },
		id: { type: 'string', serializedPrimaryKey: true },
		name: { type: 'string' },
		email: { type: 'string' },
	} as any,
});

const SqlAccount = new EntitySchema<any>({
	name: 'Account',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		email: { type: 'string' },
	} as any,
});

const rows = [
	{ name: 'Ann Lee', email: 'ann@x.io' },
	{ name: '50% off', email: 'promo@x.io' },
	{ name: '500 off', email: 'other@x.io' },
	{ name: 'a_b', email: 'under@x.io' },
	{ name: 'axb', email: 'axb@x.io' },
];

function adapterCases(getAdapter: () => MikroOrmAdapter) {
	const names = async (params: any) => (await getAdapter().list(params)).data.map((r: any) => r.name).sort();

	it('a literal % or _ matches only itself', async () => {
		expect(await names({ search: '50%' })).toEqual(['50% off']);
		expect(await names({ search: 'a_b' })).toEqual(['a_b']);
	});

	it('contains is case-insensitive', async () => {
		expect(await names({ search: 'ANN' })).toEqual(['Ann Lee']);
	});

	it('prefix matches the start only', async () => {
		expect(await names({ search: 'Lee', searchModes: { name: 'prefix', email: 'prefix' } })).toEqual([]);
		expect(await names({ search: 'Ann', searchModes: { name: 'prefix', email: 'prefix' } })).toEqual(['Ann Lee']);
	});

	it('exact matches the whole search text only', async () => {
		const modes = { name: 'contains', email: 'exact' };
		expect(await names({ search: 'ann@x', searchModes: { email: 'exact' }, searchFields: ['email'] })).toEqual([]);
		expect(await names({ search: 'ann@x.io', searchModes: { email: 'exact' }, searchFields: ['email'] })).toEqual([
			'Ann Lee',
		]);
		// Mixed: the exact field equals the whole text, or the other fields contain every term
		expect(await names({ search: 'ann@x.io', searchModes: modes })).toEqual(['Ann Lee']);
		expect(await names({ search: 'off', searchModes: modes })).toEqual(['50% off', '500 off']);
	});
}

describe('search modes (SQLite)', () => {
	let orm: MikroORM;
	let adapter: MikroOrmAdapter;
	beforeAll(async () => {
		orm = await MikroORM.init({
			driver: SqliteDriver,
			dbName: ':memory:',
			entities: [SqlAccount],
			allowGlobalContext: true,
		});
		await orm.schema.create();
		const em = orm.em.fork();
		for (const row of rows) em.create(SqlAccount, row);
		await em.flush();
		adapter = new MikroOrmAdapter(orm, SqlAccount, ['name', 'email']);
	});
	afterAll(async () => {
		await orm.close(true);
	});
	adapterCases(() => adapter);
});

describe('search modes (MongoDB)', () => {
	let mongod: MongoMemoryServer;
	let orm: MikroORM;
	let adapter: MikroOrmAdapter;
	beforeAll(async () => {
		mongod = await MongoMemoryServer.create();
		orm = await MikroORM.init({
			driver: MongoDriver,
			clientUrl: mongod.getUri(),
			dbName: 'search-modes',
			entities: [Account],
			allowGlobalContext: true,
			ensureIndexes: false,
		});
		const em = orm.em.fork();
		for (const row of rows) em.create(Account, row);
		await em.flush();
		adapter = new MikroOrmAdapter(orm, Account, ['name', 'email']);
	});
	afterAll(async () => {
		await orm?.close(true);
		await mongod?.stop();
	});
	adapterCases(() => adapter);
});

// The panel: the column's mode, requireSearch and globallySearchable = false
const Member = new EntitySchema<any>({
	name: 'Member',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		email: { type: 'string' },
		teamId: { type: 'number', nullable: true },
	} as any,
});
const Team = new EntitySchema<any>({
	name: 'Team',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
	} as any,
});

const state = { beforeList: 0 };

class MemberResource extends BaseResource {
	static slug = 'members';
	static entity = Member;
	static globallySearchableAttributes = ['email'];
	static form() {
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('name'), TextColumn.make('email').searchable({ mode: 'exact' })])
			.requireSearch();
	}
	static hooks(): ResourceHooks {
		return { beforeList: [() => void state.beforeList++] };
	}
}

class HiddenMemberResource extends MemberResource {
	static slug = 'hidden-members';
	static globallySearchable = false;
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name'), TextColumn.make('email').searchable()]);
	}
}

class TeamResource extends BaseResource {
	static slug = 'teams';
	static entity = Team;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static relations() {
		return [{ name: 'members', resource: MemberResource, localKey: 'id', foreignKey: 'teamId' }] as any;
	}
}

describe('the panel', () => {
	let app: SqlitePanel;
	let teamId: number;

	beforeAll(async () => {
		app = await startSqlitePanel([Member, Team], [MemberResource, HiddenMemberResource, TeamResource], panel => {
			panel.registerExporter('csv', exported => ({
				content: String(exported.length),
				contentType: 'text/csv',
				filename: 'm.csv',
			}));
		});
		const em = app.panel.getEm().fork();
		const team = em.create(Team, { name: 'T' });
		await em.flush();
		teamId = team.id;
		em.create(Member, { name: 'Ann', email: 'ann@x.io', teamId });
		em.create(Member, { name: 'Bob', email: 'bob@x.io', teamId });
		await em.flush();
	});
	afterAll(async () => {
		await app.close();
	});
	beforeEach(() => {
		state.beforeList = 0;
	});

	it('requireSearch answers no rows and needsSearch until a search is given, reading nothing', async () => {
		const body = await (await app.post('/members/list')).json();
		expect(body).toMatchObject({ data: [], needsSearch: true, pagination: { total: 0 } });
		expect(state.beforeList).toBe(0);
	});

	it('requireSearch still answers rows asked for by key (a relation select loading its value)', async () => {
		const em = app.panel.getEm().fork();
		const ann = await em.findOneOrFail(Member, { name: 'Ann' });
		const body = await (await app.post('/members/list', { filters: { id: [ann.id] }, perPage: 1 })).json();
		expect(body.data.map((r: any) => r.name)).toEqual(['Ann']);
		expect(body.needsSearch).toBeUndefined();
	});

	it("the column's exact mode applies to the list search", async () => {
		expect((await (await app.post('/members/list', { search: 'ann' })).json()).data).toEqual([]);
		const body = await (await app.post('/members/list', { search: 'ann@x.io' })).json();
		expect(body.data.map((r: any) => r.name)).toEqual(['Ann']);
		expect(body.needsSearch).toBeUndefined();
	});

	it('a relation list of a requireSearch table needs a search too', async () => {
		const body = await (await app.post(`/teams/${teamId}/relations/members/list`)).json();
		expect(body).toMatchObject({ data: [], needsSearch: true });
	});

	it('an export of a requireSearch table without a search exports nothing', async () => {
		const res = await app.post('/members/export', { format: 'csv' });
		expect(res.status).toBe(200);
		expect(await res.text()).toBe('0');
	});

	it("global search uses the column's mode and leaves out globallySearchable = false", async () => {
		const partial = await (await app.post('/global-search', { query: 'ann@x' })).json();
		expect(partial.members).toBeUndefined();
		const exact = await (await app.post('/global-search', { query: 'ann@x.io' })).json();
		expect(exact.members.results.map((r: any) => r.record.name)).toEqual(['Ann']);
		expect(exact['hidden-members']).toBeUndefined();
	});
});

// A search through a relation (`owner.name`, a query-builder rule on `owner->name`) gets the
// same ESCAPE fragment, on the joined table
const Owner = new EntitySchema<any>({
	name: 'Owner',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string', fieldName: 'full_name' },
	} as any,
});
const Pet = new EntitySchema<any>({
	name: 'Pet',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		label: { type: 'string' },
		owner: { kind: 'm:1', entity: () => Owner, nullable: true },
	} as any,
});

describe('search through a relation (SQLite)', () => {
	let orm: MikroORM;
	let adapter: MikroOrmAdapter;
	beforeAll(async () => {
		orm = await MikroORM.init({
			driver: SqliteDriver,
			dbName: ':memory:',
			entities: [Owner, Pet],
			allowGlobalContext: true,
		});
		await orm.schema.create();
		const em = orm.em.fork();
		const promo = em.create(Owner, { name: '50% Ann' });
		const other = em.create(Owner, { name: '500 Bob' });
		em.create(Pet, { label: 'Rex', owner: promo });
		em.create(Pet, { label: 'Tom', owner: other });
		await em.flush();
		adapter = new MikroOrmAdapter(orm, Pet, ['label']);
	});
	afterAll(async () => {
		await orm.close(true);
	});
	const labels = async (params: any) => (await adapter.list(params)).data.map((r: any) => r.label).sort();
	const rule = (value: string) => ({
		type: 'owner->name',
		dataType: 'text',
		data: { operator: 'contains', settings: { field: 'owner->name', value } },
	});

	it('a literal % in a relation search field matches only itself', async () => {
		expect(await labels({ search: '50%', searchFields: ['owner.name'] })).toEqual(['Rex']);
		expect(await labels({ search: 'ann', searchFields: ['label', 'owner.name'] })).toEqual(['Rex']);
	});

	it('a query-builder rule on a relation path escapes too', async () => {
		expect(await labels({ queryBuilders: { f: [rule('50%')] } })).toEqual(['Rex']);
		expect(await labels({ queryBuilders: { f: [rule('ANN')] } })).toEqual(['Rex']);
	});
});

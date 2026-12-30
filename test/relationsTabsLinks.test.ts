import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	BaseResource,
	FormBuilder,
	mask,
	Page,
	Panel,
	SelectInput,
	TableBlock,
	TabsBlock,
	TableBuilder,
	TextColumn,
	TextInput,
	type RelationConfig,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { getLogger } from '../src/http/logger';

/**
 * 5.6 (Gamnoid's panel): a relation keyed by another property than the id listed by the id all
 * the same; a relation could not be shown without its buttons; the page sent a tab's rules, which
 * are other rules the next day; a cell could only link by an id that is a column of its own, and
 * linked to pages its reader cannot open.
 */
const scalar = (type: string, more = {}) => ({ type, nullable: true, ...more });
const key = { type: 'number', primary: true, autoincrement: true };
const Studio = new EntitySchema<any>({ name: 'Studio', properties: { id: key, name: scalar('string') } as any });
const Game = new EntitySchema<any>({
	name: 'Game',
	properties: {
		id: key,
		title: scalar('string'),
		code: scalar('string'),
		steamId: scalar('number'),
		ref: scalar('string', { hidden: true }),
		notes: scalar('string', { lazy: true }),
		studio: { kind: 'm:1', entity: () => Studio, nullable: true },
	} as any,
});
const Sale = new EntitySchema<any>({
	name: 'Sale',
	properties: {
		id: key,
		buyer: scalar('string'),
		dueOn: scalar('string'),
		gameCode: scalar('string'),
		gameRow: scalar('string'),
		steam: scalar('string'),
		gameRef: scalar('string'),
		studioId: scalar('number'),
		game: { kind: 'm:1', entity: () => Game, nullable: true },
	} as any,
});

const tenant = { today: '2026-01-02' };
let refused = new Set<string>();

class StudioResource extends BaseResource {
	static slug = 'studios';
	static entity = Studio;
	static form = () => FormBuilder.make().schema([TextInput.make('name')]);
	static table = () => TableBuilder.make().columns([TextColumn.make('name')]);
}
class SaleResource extends BaseResource {
	static slug = 'sales';
	static entity = Sale;
	static form = () => FormBuilder.make().schema([TextInput.make('buyer'), SelectInput.make('gameCode').options({})]);
	static table = () =>
		TableBuilder.make()
			.columns([
				TextColumn.make('buyer').deeplink({ resource: 'games', idField: 'gameRow' }),
				TextColumn.make('dueOn').deeplink({ page: 'calendar' }),
				TextColumn.make('gameRef').deeplink({ resource: 'games', idField: 'game.id', edit: true }),
				TextColumn.make('steam').deeplink({ resource: 'studios', tab: 'all' }),
			])
			.tabs([
				{
					key: 'late',
					label: 'Late',
					queryBuilder: [
						{
							type: 'dueOn',
							dataType: 'text',
							data: { operator: '<', settings: { field: 'dueOn', value: tenant.today } },
						},
					] as any,
				},
				{ key: 'every', label: 'Every', queryBuilder: [] },
			]);
}
class CalendarPage extends Page {
	static slug = 'calendar';
	static label = 'Calendar';
	static blocks = () => [
		TabsBlock.make().tab('Sales', [
			TableBlock.make(
				TableBuilder.make().columns([
					TextColumn.make('buyer').deeplink({ resource: 'games', idField: 'gameRow' }),
				]),
			),
		]),
	];
}
const to = (name: string, localKey: string, foreignKey: string, more = {}): RelationConfig => ({
	name,
	resource: SaleResource,
	localKey,
	foreignKey,
	...more,
});
class GameResource extends BaseResource {
	static slug = 'games';
	static entity = Game;
	static form = () => FormBuilder.make().schema([TextInput.make('title')]);
	static table = () => TableBuilder.make().columns([TextColumn.make('title')]);
	static relations = () => [
		to('byId', 'id', 'gameRow'),
		to('byCode', 'code', 'gameCode'),
		to('bySteam', 'steamId', 'steam'),
		to('byRef', 'ref', 'gameRef'),
		to('byNotes', 'notes', 'buyer'),
		to('byStudio', 'studio', 'studioId'),
		to('byTypo', 'cdoe', 'gameRow'),
		to('shown', 'code', 'gameCode', { readOnly: true, headerActions: false, tab: null }),
	];
}

let panel: Panel;
let adapter: InMemoryHttpAdapter;
let api: string;

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Studio, Game, Sale], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([StudioResource, GameResource, SaleResource])
		.pages([CalendarPage]);
	panel.registerPageAccessCheckHook(slug => !refused.has(slug));
	panel.registerCapabilitiesFilterHook((capabilities, slug) => ({
		...capabilities,
		...(refused.has(slug) ? { canView: false } : {}),
		...(refused.has(`${slug}:edit`) ? { canEdit: false } : {}),
	}));
	await panel.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;

	const em = panel.getEm().fork();
	const studio = em.create(Studio, { name: 'S' });
	await em.flush();
	const first = em.create(Game, { title: 'A', code: 'alpha', steamId: 10, ref: 'r1', notes: 'ann', studio });
	const second = em.create(Game, { title: 'B' });
	await em.flush();
	const sale = (buyer: string, more: object) => em.create(Sale, { buyer, ...more });
	sale('ann', { gameCode: 'alpha', gameRow: '1', steam: '10', gameRef: 'r1', studioId: studio.id, game: first });
	sale('bob', { gameCode: 'alpha', gameRow: '2', dueOn: '2026-01-01', game: second });
	sale('cid', { gameCode: '2', gameRef: '2', dueOn: '2026-01-03' });
	await em.flush();
});

afterAll(() => adapter.close());
afterEach(() => void (refused = new Set()));

const post = async (path: string, body: unknown = {}) => {
	const res = await fetch(`${api}${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
	return { status: res.status, body: await res.json() };
};
const buyers = (answer: { body: any }) => answer.body.data.map((row: any) => row.buyer).sort();

describe('a relation by its localKey', () => {
	const related = async (name: string, game = 1) => buyers(await post(`/games/${game}/relations/${name}/list`));

	it("lists by the parent's value of that property", async () => {
		expect(await related('byId')).toEqual(['ann']);
		expect(await related('byCode')).toEqual(['ann', 'bob']);
		expect(await related('bySteam')).toEqual(['ann']); // a number, stored as text by the sales
		expect(await related('byStudio')).toEqual(['ann']); // a relation: its key
	});

	it('reads a property the record itself does not show', async () => {
		expect(await related('byRef')).toEqual(['ann']); // hidden
		expect(await related('byNotes')).toEqual(['ann']); // lazy
	});

	it('a parent without a value has no related records, and gets none', async () => {
		// ("2" is the id of this game, and the code of nobody's)
		for (const name of ['byCode', 'bySteam', 'byRef', 'byNotes', 'byStudio']) {
			expect(await related(name, 2), name).toEqual([]);
		}
		const added = await post('/games/2/relations/byCode', { buyer: 'dee' });
		expect(added).toMatchObject({ status: 400, body: { code: 'relation_no_key' } });
	});

	it('adds with that value', async () => {
		const added = await post('/games/1/relations/bySteam', { buyer: 'dee' });
		expect(added.status).toBe(201);
		const [sale] = await panel.getEm().fork().find(Sale, { buyer: 'dee' });
		expect(sale.steam).toBe('10');
		await panel.getEm().fork().nativeDelete(Sale, { buyer: 'dee' });
	});

	it('a localKey the records do not have is the id, and is told once', async () => {
		const warned = vi.spyOn(getLogger(), 'warn').mockImplementation(() => {});
		expect(await related('byTypo')).toEqual(['ann']);
		expect(await related('byTypo', 2)).toEqual(['bob']);
		expect(warned.mock.calls.filter(([message]) => message.includes('"cdoe"'))).toHaveLength(1);
		warned.mockRestore();
	});
});

describe('a read-only relation', () => {
	it('tells the page what to show, and refuses to add', async () => {
		const { relations } = await (await fetch(`${api}/games/relations`)).json();
		const find = (name: string) => relations.find((r: any) => r.name === name);
		expect(find('shown')).toMatchObject({ readOnly: true, headerActions: false, tab: null });
		expect(find('byCode')).not.toHaveProperty('readOnly');
		expect(find('byCode')).not.toHaveProperty('tab');
		const added = await post('/games/1/relations/shown', { buyer: 'dee' });
		expect(added).toMatchObject({ status: 403, body: { code: 'relation_read_only' } });
		expect(buyers(await post('/games/1/relations/shown/list'))).toEqual(['ann', 'bob']);
	});
});

describe('tabs by key', () => {
	it("applies the table's rules of now", async () => {
		expect(buyers(await post('/sales/list', { tab: 'late' }))).toEqual(['bob']);
		tenant.today = '2026-01-04';
		expect(buyers(await post('/sales/list', { tab: 'late' }))).toEqual(['bob', 'cid']);
		expect(buyers(await post('/games/1/relations/byCode/list', { tab: 'late' }))).toEqual(['bob']);
		expect(buyers(await post('/sales/list', { tab: 'every' }))).toHaveLength(3);
	});

	it('takes the key when a page sends outdated rules with it', async () => {
		const queryBuilders = { __activeTab: [{ field: 'buyer', operator: 'eq', value: 'nobody' }] };
		expect(buyers(await post('/sales/list', { tab: 'every', queryBuilders }))).toHaveLength(3);
	});

	it('refuses a tab the table does not have', async () => {
		expect(await post('/sales/list', { tab: 'gone' })).toMatchObject({
			status: 400,
			body: { code: 'tab_unknown' },
		});
	});

	it("still takes a tab's rules, as older pages send them", async () => {
		const [{ queryBuilder }] = (SaleResource.table().toJSON() as any).tabs;
		expect(buyers(await post('/sales/list', { queryBuilders: { __activeTab: queryBuilder } }))).toHaveLength(2);
	});
});

describe('cell links', () => {
	const rows = async () => (await post('/sales/list', { sort: 'buyer' })).body.data;
	const links = async () => {
		const { schema } = await (await fetch(`${api}/sales/schema/table`)).json();
		return Object.fromEntries(schema.columns.map((column: any) => [column.name, column.deeplink]));
	};

	it('the rows carry the ids, without the fields they come from', async () => {
		const [ann, bob, cid] = await rows();
		expect(ann.__links).toEqual({ buyer: '1', gameRef: '1' });
		expect(bob.__links).toEqual({ buyer: '2', gameRef: '2' });
		expect(cid.__links).toEqual({});
		expect(ann).not.toHaveProperty('gameRow');
		expect(ann).not.toHaveProperty('game');
		expect((await post('/games/1/relations/byId/list')).body.data[0].__links).toEqual({ buyer: '1', gameRef: '1' });
	});

	it('a user who may not open the target gets no link and no id', async () => {
		expect(await links()).toMatchObject({
			buyer: { resource: 'games', idField: 'gameRow' },
			dueOn: { page: 'calendar' },
			gameRef: { edit: true },
			steam: { resource: 'studios', tab: 'all' },
		});
		refused = new Set(['games:edit', 'calendar', 'studios']);
		const some = await links();
		expect(some.gameRef).toMatchObject({ edit: false });
		expect(some.dueOn).toBeUndefined();
		expect(some.steam).toBeUndefined();
		refused = new Set(['games']);
		expect((await links()).buyer).toBeUndefined();
		expect((await rows())[0].__links).toEqual({});
	});

	it('a table on a page links to what its reader may open', async () => {
		const column = async () => {
			const { page } = await (await fetch(`${api}/pages/calendar`)).json();
			return page.blocks[0].tabs[0].blocks[0].table.columns[0];
		};
		expect((await column()).deeplink).toMatchObject({ resource: 'games' });
		refused = new Set(['games']);
		expect(await column()).not.toHaveProperty('deeplink');
	});

	it('takes exactly one of id, idField and tab', () => {
		const make = (config: any) => () => TextColumn.make('x').deeplink(config);
		expect(make({ resource: 'games' })).toThrow('exactly one');
		expect(make({ resource: 'games', id: '1', tab: 'x' })).toThrow('exactly one');
		expect(make({ resource: 'games', tab: 'x' })).not.toThrow();
	});

	describe('links through a relation', () => {
		const Country = new EntitySchema<any>({
			name: 'Country',
			properties: { code: { type: 'string', primary: true }, name: scalar('string') } as any,
		});
		const Order = new EntitySchema<any>({
			name: 'Order',
			properties: {
				id: key,
				buyer: scalar('string'),
				status: scalar('string'),
				game: { kind: 'm:1', entity: () => Game, nullable: true },
				country: { kind: 'm:1', entity: () => Country, nullable: true },
			} as any,
		});
		const simple = (slug: string, entity: any, field: string, more = {}) => {
			const Simple = class extends BaseResource {
				static slug = slug;
				static entity = entity;
				static form = () => FormBuilder.make().schema([TextInput.make(field)]);
				static table = () => TableBuilder.make().columns([TextColumn.make(field)]);
			};
			return Object.assign(Simple, more) as any;
		};
		const linksOf = async (paths: Record<string, string>, populate: string[], games = {}, own: any[] = []) => {
			const http = new InMemoryHttpAdapter();
			const other = Panel.make('admin')
				.httpAdapter(http)
				.adminClient(false)
				.orm(
					{
						driver: SqliteDriver,
						dbName: ':memory:',
						entities: [Studio, Game, Country, Order],
						allowGlobalContext: true,
					},
					{ migrate: false, updateSchema: true },
				);
			const Orders = simple('orders', Order, 'buyer', {
				table: () =>
					TableBuilder.make()
						.columns(
							Object.entries(paths).map(([name, idField]) =>
								TextColumn.make(name).deeplink({ resource: 'games', idField }),
							),
						)
						.populate(populate.map(path => ({ path })))
						.queryBuilder(own),
			});
			other.resources([
				simple('games', Game, 'title', {
					relations: () => [{ name: 'orders', resource: Orders, localKey: 'id', foreignKey: 'game' }],
					...games,
				}),
				Orders,
			]);
			await other.start(0);
			const em = other.getEm().fork();
			em.create(Game, { title: 'first' });
			await em.flush();
			const game = em.create(Game, { title: 'secret.person@example.com', steamId: 77 });
			const country = em.create(Country, { code: 'AL', name: 'Albania' });
			em.create(Order, { buyer: 'ann', status: 'ok', game, country });
			em.create(Order, { buyer: 'bob', status: 'gone', game, country });
			await em.flush();
			const list = async (path: string) => {
				const res = await fetch(`http://127.0.0.1:${http.getPort()}/kratosjs/api${path}`, { method: 'POST' });
				return (await res.json()).data as any[];
			};
			const rows = await list('/orders/list');
			const related = await list('/games/2/relations/orders/list');
			http.close();
			return { links: rows[0].__links, rows, related };
		};

		it.each([[[]], [['game', 'country']]])('gives the key, loaded or not (%j)', async populate => {
			const { links } = await linksOf({ buyer: 'game', status: 'country', country: 'country.id' }, populate);
			expect(links).toEqual({ buyer: '2', status: 'AL', country: 'AL' });
		});

		it('another field of the related record needs it loaded, and is never replaced by its key', async () => {
			await expect(linksOf({ buyer: 'game.steamId' }, [])).rejects.toThrow('needs the relation "game"');
			expect((await linksOf({ buyer: 'game.steamId' }, ['game'])).links).toEqual({ buyer: '77' });
		});

		it('a masked field of the related record stops the start', async () => {
			const masked = { maskedFields: { title: mask.email() } };
			await expect(linksOf({ buyer: 'game.title' }, ['game'], masked)).rejects.toThrow('which is masked');
		});

		it("the related table's own rules apply in a relation too", async () => {
			const rule = {
				type: 'status',
				dataType: 'text',
				data: { operator: 'equals', settings: { field: 'status', value: 'ok' } },
			};
			const { rows, related } = await linksOf({ buyer: 'game' }, [], {}, [rule]);
			expect(rows).toHaveLength(1);
			expect(related).toHaveLength(1);
		});
	});

	it('an idField a list never holds stops the start', async () => {
		class Broken extends GameResource {
			static relations = () => [];
			static table = () =>
				TableBuilder.make().columns([TextColumn.make('title').deeplink({ resource: 'games', idField: 'ref' })]);
		}
		const other = Panel.make('other')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [Studio, Game, Sale] },
				{ migrate: false, updateSchema: true },
			)
			.resources([Broken]);
		await expect(other.start(0)).rejects.toThrow('idField "ref"');
		await other.stop().catch(() => {});
	});
});

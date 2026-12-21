import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	BaseResource,
	BulkAction,
	FormBuilder,
	StatsWidget,
	TableBuilder,
	TextColumn,
	TextInput,
	getRequestContext,
	type ResourceHooks,
	type ScopeEvent,
} from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * The `scope` hook is the one channel for row scoping (Gamnoid #40): one handler, and every
 * read the panel makes of the resource is scoped (list and its count, the record view,
 * the records of actions, bulk delete and exports by id, the export of the list, relation
 * lists, global search, the relation picker, the widgets' list query), and so are the record
 * loads of update and delete. A scope with an `undefined` value throws instead of widening.
 */
const Box = new EntitySchema<any>({
	name: 'Box',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		tenant: { type: 'string' },
	} as any,
});

const Item = new EntitySchema<any>({
	name: 'Item',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		tenant: { type: 'string' },
		boxId: { type: 'number', nullable: true },
	} as any,
});

const state = {
	tenant: 'a' as string | undefined,
	touched: [] as string[],
	exported: [] as string[],
	operations: [] as string[],
};

const tenantScope = (event: ScopeEvent) => {
	state.operations.push(event.operation);
	return { tenant: state.tenant };
};

class ItemResource extends BaseResource {
	static slug = 'items';
	static entity = Item;
	static globallySearchableAttributes = ['title'];
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title').searchable()])
			.bulkActions([BulkAction.make('touch')]);
	}
	static widgets() {
		return [
			StatsWidget.make('count').render(async (em, entity) => {
				const ctx = getRequestContext()!;
				const where = await ctx.databaseAdapter!.buildFiltersQuery(ctx.listParams!);
				return em.count(entity, where);
			}),
		];
	}
	static actions() {
		return {
			touch: async ({ records }: any) => {
				state.touched = records.map((r: any) => r.title).sort();
				return { success: true };
			},
		};
	}
	// No find or list hooks: the scope hook alone covers every read
	static hooks(): ResourceHooks {
		return { scope: [tenantScope] };
	}
}

class BoxResource extends BaseResource {
	static slug = 'boxes';
	static entity = Box;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static relations() {
		return [{ name: 'items', resource: ItemResource, localKey: 'id', foreignKey: 'boxId' }] as any;
	}
	static hooks(): ResourceHooks {
		return { scope: [() => ({ tenant: state.tenant })] };
	}
}

let app: SqlitePanel;
const ids: Record<string, number> = {};

beforeAll(async () => {
	app = await startSqlitePanel([Box, Item], [ItemResource, BoxResource], panel => {
		panel.registerExporter('csv', rows => {
			state.exported = rows.map((r: any) => r.title).sort();
			return { content: 'x', contentType: 'text/csv', filename: 'items.csv' };
		});
	});
	const em = app.panel.getEm().fork();
	for (const [name, tenant] of [
		['Box a', 'a'],
		['Box b', 'b'],
	]) {
		const box = em.create(Box, { name, tenant });
		await em.flush();
		ids[name] = box.id;
	}
	for (const [title, tenant, box] of [
		['Alpha a', 'a', 'Box a'],
		['Alpha b', 'b', 'Box a'],
		['Beta a', 'a', 'Box a'],
	]) {
		const item = em.create(Item, { title, tenant, boxId: ids[box] });
		await em.flush();
		ids[title] = item.id;
	}
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	state.tenant = 'a';
	state.touched = [];
	state.exported = [];
	state.operations = [];
});

const json = async (res: Response) => {
	expect(res.status).toBe(200);
	return res.json();
};
const titles = (body: any) => body.data.map((r: any) => r.title).sort();
const stored = async (id: number) => app.panel.getEm().fork().findOne(Item, { id });

describe('the scope hook covers every read', () => {
	it('list rows and the count', async () => {
		const body = await json(await app.post('/items/list'));
		expect(titles(body)).toEqual(['Alpha a', 'Beta a']);
		expect(body.pagination.total).toBe(2);
		expect(state.operations).toEqual(['list']);
	});

	it('the record view', async () => {
		expect((await app.get(`/items/${ids['Alpha a']}`)).status).toBe(200);
		expect((await app.get(`/items/${ids['Alpha b']}`)).status).toBe(404);
	});

	it('the records of a bulk action', async () => {
		const res = await app.post('/items/actions', {
			action: 'touch',
			data: { recordIds: [ids['Alpha a'], ids['Alpha b']] },
		});
		expect(res.status).toBe(200);
		expect(state.touched).toEqual(['Alpha a']);
	});

	it('the export of the list and of selected rows', async () => {
		expect((await app.post('/items/export', { format: 'csv' })).status).toBe(200);
		expect(state.exported).toEqual(['Alpha a', 'Beta a']);
		const res = await app.post('/items/export', { format: 'csv', recordIds: [ids['Alpha a'], ids['Alpha b']] });
		expect(res.status).toBe(200);
		expect(state.exported).toEqual(['Alpha a']);
	});

	it('relation lists, and the parent is scoped too', async () => {
		const body = await json(await app.post(`/boxes/${ids['Box a']}/relations/items/list`));
		expect(titles(body)).toEqual(['Alpha a', 'Beta a']);
		expect(body.pagination.total).toBe(2);
		expect((await app.post(`/boxes/${ids['Box b']}/relations/items/list`)).status).toBe(404);
	});

	it('global search', async () => {
		const body = await json(await app.post('/global-search', { query: 'Alpha' }));
		expect(body.items.results.map((r: any) => r.record.title)).toEqual(['Alpha a']);
	});

	it('the relation picker and its load by ids', async () => {
		expect(titles(await json(await app.post('/items/list', { search: 'Alpha' })))).toEqual(['Alpha a']);
		const byIds = await json(
			await app.post('/items/list', { filters: { id: [ids['Alpha a'], ids['Alpha b']] }, perPage: 2 }),
		);
		expect(titles(byIds)).toEqual(['Alpha a']);
	});

	it("the widgets' list query", async () => {
		const body = await json(await app.post('/items/widgets'));
		expect(body.widgets.count).toBe(2);
	});
});

describe('the scope hook covers the writes', () => {
	it('an update of a record out of scope is not found and changes nothing', async () => {
		const res = await app.post(`/items/update/${ids['Alpha b']}`, { title: 'hacked' });
		expect(res.status).toBe(404);
		expect((await stored(ids['Alpha b']))?.title).toBe('Alpha b');
	});

	it('a bulk delete with a record out of scope deletes nothing', async () => {
		const res = await app.post('/items/bulk-delete', { ids: [ids['Alpha b']] });
		expect(res.status).toBe(404);
		expect(await stored(ids['Alpha b'])).not.toBeNull();
	});

	it('Resource.update/delete called directly are scoped too', async () => {
		const instance = app.panel.createResourceInstance(app.panel.getResource('items')!);
		await expect(instance.update(ids['Alpha b'], { title: 'x' })).rejects.toMatchObject({ status: 404 });
		await expect(instance.delete([ids['Alpha a'], ids['Alpha b']])).rejects.toMatchObject({ status: 404 });
		expect(await stored(ids['Alpha a'])).not.toBeNull();
		expect(state.operations).toEqual(['update', 'delete']);
	});
});

describe('a scope fails closed', () => {
	it('a scope with an undefined value refuses the read instead of listing everything', async () => {
		state.tenant = undefined;
		expect((await app.post('/items/list')).status).toBe(500);
		expect((await app.get(`/items/${ids['Alpha a']}`)).status).toBe(500);
	});

	it('an empty scope matches nothing', async () => {
		const instance = app.panel.createResourceInstance(app.panel.getResource('items')!);
		(instance as any).hooks = { scope: [() => ({})] };
		expect((await instance.list({})).data).toHaveLength(0);
		expect(await instance.findById(ids['Alpha a'])).toBeNull();
	});

	it('an empty ctx.scope ANDed with the scope hook still matches nothing', async () => {
		const instance = app.panel.createResourceInstance(app.panel.getResource('items')!);
		(instance as any).hooks = {
			scope: [tenantScope],
			beforeList: [(ctx: any) => (ctx.scope = {})],
		};
		expect((await instance.list({})).data).toHaveLength(0);
	});
});

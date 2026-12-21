import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	BaseResource,
	FormBuilder,
	TableBuilder,
	TextColumn,
	TextInput,
	type ResourceHandlers,
	type ResourceHooks,
} from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #25: `static handlers = { create?, update?, delete? }` replaces the adapter's write
 * with the app's function, called with the validated data, the user and an entity manager
 * inside `em.transactional` (so the app can take its locks and write several tables in one
 * transaction). The hooks still run around it.
 */
const Save = new EntitySchema<any>({
	name: 'Save',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		slot: { type: 'string' },
		revision: { type: 'number', default: 0 },
		locked: { type: 'string', nullable: true },
	} as any,
});
const Ledger = new EntitySchema<any>({
	name: 'Ledger',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		entry: { type: 'string' },
	} as any,
});

const state = {
	calls: [] as any[],
	hooks: [] as string[],
	fail: false,
};

class SaveResource extends BaseResource {
	static slug = 'saves';
	static entity = Save;
	static form() {
		return FormBuilder.make().schema([TextInput.make('slot'), TextInput.make('locked').disabled()]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('slot')]);
	}
	static handlers: ResourceHandlers = {
		create: async ({ data, em }) => {
			state.calls.push({ op: 'create', data, inTransaction: em.isInTransaction() });
			em.create(Ledger, { entry: `create ${data.slot}` });
			const save = em.create(Save, { ...data, revision: 1 });
			await em.flush();
			if (state.fail) throw new Error('quota exceeded');
			return save;
		},
		update: async ({ id, data, previous, em }) => {
			state.calls.push({ op: 'update', id, data, previous: previous?.slot, inTransaction: em.isInTransaction() });
			const save = await em.findOneOrFail(Save, { id: Number(id) });
			em.assign(save, { ...data, revision: save.revision + 1 });
			em.create(Ledger, { entry: `update ${id}` });
		},
		delete: async ({ ids, em }) => {
			state.calls.push({ op: 'delete', ids, inTransaction: em.isInTransaction() });
			await em.nativeDelete(Save, { id: { $in: ids.map(Number) } });
			em.create(Ledger, { entry: `delete ${ids.join(',')}` });
		},
	};
	static hooks(): ResourceHooks {
		return {
			beforeCreate: [
				ctx => {
					state.hooks.push('beforeCreate');
					ctx.input.data![0] = { ...ctx.input.data![0], slot: `${ctx.input.data![0].slot}!` };
				},
			],
			afterCreate: [ctx => void state.hooks.push(`afterCreate:${ctx.output.records[0]?.revision}`)],
			afterUpdate: [ctx => void state.hooks.push(`afterUpdate:${ctx.output.records[0]?.revision}`)],
			afterDelete: [ctx => void state.hooks.push(`afterDelete:${ctx.output.records.length}`)],
		};
	}
}

let app: SqlitePanel;

beforeAll(async () => {
	app = await startSqlitePanel([Save, Ledger], [SaveResource]);
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	state.calls = [];
	state.hooks = [];
	state.fail = false;
});

const ledger = async () => (await app.panel.getEm().fork().find(Ledger, {})).map((l: any) => l.entry);

describe('resource handlers', () => {
	it('create calls the handler with the validated data, in a transaction, hooks around it', async () => {
		const adapter = app.panel.getResource('saves')!.adapter;
		const create = vi.spyOn(adapter, 'create');
		const res = await app.post('/saves', { slot: 'a', locked: 'x', unknown: 1 });
		expect(res.status).toBe(201);
		expect(create).not.toHaveBeenCalled();
		create.mockRestore();
		expect(state.calls).toEqual([{ op: 'create', data: { slot: 'a!' }, inTransaction: true }]);
		expect(state.hooks).toEqual(['beforeCreate', 'afterCreate:1']);
		const body = await res.json();
		expect(body.data.slot).toBe('a!');
		expect(await ledger()).toContain('create a!');
	});

	it('a handler that throws rolls its writes back', async () => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
		state.fail = true;
		const res = await app.post('/saves', { slot: 'b' });
		spy.mockRestore();
		expect(res.status).toBe(500);
		expect(await ledger()).not.toContain('create b!');
		expect(await app.panel.getEm().fork().findOne(Save, { slot: 'b!' })).toBeNull();
	});

	it('update calls the handler with the id, the data and the stored row; the answer is the stored row', async () => {
		const id = (await (await app.post('/saves', { slot: 'c' })).json()).data.id;
		state.calls = [];
		state.hooks = [];
		const res = await app.post(`/saves/update/${id}`, { slot: 'c2' });
		expect(res.status).toBe(200);
		expect(state.calls).toEqual([
			{ op: 'update', id: String(id), data: { slot: 'c2' }, previous: 'c!', inTransaction: true },
		]);
		expect(state.hooks).toEqual(['afterUpdate:2']);
		expect((await res.json()).data.slot).toBe('c2');
		expect(await ledger()).toContain(`update ${id}`);
	});

	it('delete calls the handler with the ids', async () => {
		const id = (await (await app.post('/saves', { slot: 'd' })).json()).data.id;
		state.calls = [];
		state.hooks = [];
		const res = await app.post('/saves/bulk-delete', { ids: [id] });
		expect(res.status).toBe(200);
		expect(state.calls).toEqual([{ op: 'delete', ids: [String(id)], inTransaction: true }]);
		expect(state.hooks).toEqual(['afterDelete:1']);
		expect(await app.panel.getEm().fork().findOne(Save, { id })).toBeNull();
	});
});

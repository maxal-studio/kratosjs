import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaseResource, BulkAction, FormBuilder, TableBuilder, TextColumn, TextInput, type ResourceHooks } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #32: the find hooks, the create/update hooks and the panel's `dataFilter` saw
 * records already cut down to the form's fields, so a resource without a form (or a guard
 * reading a field outside it) saw only `id`. They now see the stored row; the form/table
 * field filter runs after them, just before the answer.
 */
const Claim = new EntitySchema<any>({
	name: 'Claim',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string', nullable: true },
		adminId: { type: 'string' },
		code: { type: 'string', nullable: true },
		secret: { type: 'string', nullable: true },
	} as any,
});

const Item = new EntitySchema<any>({
	name: 'Item',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		claimCode: { type: 'string', nullable: true },
	} as any,
});

const seen = {
	afterFindById: [] as any[],
	afterCreate: [] as any[],
	afterUpdate: [] as any[],
	dataFilter: [] as { operation: string; records: any[] }[],
};

/** A read-only resource with no form: its guard reads `adminId`. */
class ClaimResource extends BaseResource {
	static slug = 'claims';
	static entity = Claim;
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title')])
			.bulkActions([BulkAction.make('touch')]);
	}
	static actions() {
		return { touch: async () => ({ success: true }) };
	}
	static relations() {
		return [{ name: 'items', resource: ItemResource, localKey: 'code', foreignKey: 'claimCode' }] as any;
	}
	static hooks(): ResourceHooks {
		return {
			afterFindById: [
				ctx => {
					seen.afterFindById.push({ ...ctx.output.records[0] });
					if (ctx.output.records[0]?.adminId !== 'me') ctx.output.records = [null];
				},
			],
		};
	}
}

class ItemResource extends BaseResource {
	static slug = 'items';
	static entity = Item;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
}

/** A resource with a form that leaves `adminId` and `secret` out. */
class NoteClaimResource extends BaseResource {
	static slug = 'note-claims';
	static entity = Claim;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
	static hooks(): ResourceHooks {
		return {
			beforeCreate: [
				ctx => {
					ctx.input.data![0] = { ...ctx.input.data![0], adminId: 'me', secret: 's3cret' };
				},
			],
			afterCreate: [ctx => void seen.afterCreate.push({ ...ctx.output.records[0] })],
			afterUpdate: [ctx => void seen.afterUpdate.push({ ...ctx.output.records[0] })],
		};
	}
}

let app: SqlitePanel;
let mine: number;
let theirs: number;

beforeAll(async () => {
	app = await startSqlitePanel([Claim, Item], [ClaimResource, ItemResource, NoteClaimResource], panel => {
		panel.registerDataFilterHook((records, slug, operation) => {
			seen.dataFilter.push({ operation, records: records.map(r => ({ ...r })) });
			return records;
		});
	});
	const em = app.panel.getEm().fork();
	const a = em.create(Claim, { title: 'Mine', adminId: 'me', code: 'C-1', secret: 'x' });
	const b = em.create(Claim, { title: 'Theirs', adminId: 'other', code: 'C-2', secret: 'y' });
	await em.flush();
	mine = a.id;
	theirs = b.id;
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	seen.afterFindById = [];
	seen.afterCreate = [];
	seen.afterUpdate = [];
	seen.dataFilter = [];
});

describe('hooks and dataFilter see the stored row', () => {
	it('a find hook of a resource without a form reads fields outside the form', async () => {
		expect((await app.get(`/claims/${mine}`)).status).toBe(200);
		expect((await app.get(`/claims/${theirs}`)).status).toBe(404);
		expect(seen.afterFindById[0]).toMatchObject({ adminId: 'me', code: 'C-1' });
	});

	it('the answer still carries only the form fields (and the key)', async () => {
		const body = await (await app.get(`/claims/${mine}`)).json();
		expect(body.data.adminId).toBeUndefined();
		expect(body.data.secret).toBeUndefined();
		expect(body.data.id).toBe(mine);
	});

	it('dataFilter sees the stored row for findById and for the records of an action', async () => {
		await app.get(`/claims/${mine}`);
		expect(seen.dataFilter.find(d => d.operation === 'findById')?.records[0]).toMatchObject({ adminId: 'me' });
		seen.dataFilter = [];
		const res = await app.post('/claims/actions', { action: 'touch', data: { recordIds: [mine] } });
		expect(res.status).toBe(200);
		expect(seen.dataFilter[0].records[0]).toMatchObject({ adminId: 'me' });
	});

	it('afterCreate and afterUpdate see the stored row; the answer does not', async () => {
		const res = await app.post('/note-claims', { title: 'New' });
		expect(res.status).toBe(201);
		const created = (await res.json()).data;
		expect(seen.afterCreate[0]).toMatchObject({ title: 'New', adminId: 'me', secret: 's3cret' });
		expect(created.secret).toBeUndefined();
		expect(created.adminId).toBeUndefined();

		const upd = await app.post(`/note-claims/update/${created.id}`, { title: 'Renamed' });
		expect(upd.status).toBe(200);
		expect(seen.afterUpdate[0]).toMatchObject({ title: 'Renamed', adminId: 'me' });
		expect((await upd.json()).data.secret).toBeUndefined();
	});

	it("a relation create stores the parent's local key even when it is not a form field", async () => {
		const res = await app.post(`/claims/${mine}/relations/items`, { name: 'Part' });
		expect(res.status).toBe(201);
		const stored = await app.panel.getEm().fork().findOne(Item, { name: 'Part' });
		expect(stored?.claimCode).toBe('C-1');
	});
});

import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaseResource, BulkAction, FormBuilder, TableBuilder, TextColumn, TextInput, type ResourceHooks } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #40: `ctx.scope` is the channel for row scoping. A hook sets a MikroORM filter
 * there and the panel ANDs it into every read of the operation: list, its count, findById,
 * the records of bulk actions and bulk delete (findManyById), relation lists, global search
 * and export. The client cannot address it.
 */
const Folder = new EntitySchema<any>({
	name: 'Folder',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
	} as any,
});

const Doc = new EntitySchema<any>({
	name: 'Doc',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		tenant: { type: 'string' },
		folderId: { type: 'number', nullable: true },
	} as any,
});

const state = { tenant: 'a' as string | undefined, touched: [] as string[], exported: [] as string[] };

class DocResource extends BaseResource {
	static slug = 'docs';
	static entity = Doc;
	static globallySearchableAttributes = ['title'];
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title').searchable()])
			.bulkActions([BulkAction.make('touch')]);
	}
	static actions() {
		return {
			touch: async ({ records }: any) => {
				state.touched = records.map((r: any) => r.title);
				return { success: true };
			},
		};
	}
	static hooks(): ResourceHooks {
		const scope = (ctx: any) => {
			ctx.scope = { tenant: state.tenant };
		};
		return { beforeList: [scope], beforeFindById: [scope] };
	}
}

class FolderResource extends BaseResource {
	static slug = 'folders';
	static entity = Folder;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static relations() {
		return [{ name: 'docs', resource: DocResource, localKey: 'id', foreignKey: 'folderId' }] as any;
	}
}

let app: SqlitePanel;
const ids: Record<string, number> = {};

beforeAll(async () => {
	app = await startSqlitePanel([Folder, Doc], [DocResource, FolderResource], panel => {
		panel.registerExporter('csv', rows => {
			state.exported = rows.map((r: any) => r.title).sort();
			return { content: 'x', contentType: 'text/csv', filename: 'docs.csv' };
		});
	});
	const em = app.panel.getEm().fork();
	const folder = em.create(Folder, { name: 'F' });
	await em.flush();
	for (const [title, tenant] of [
		['Alpha a', 'a'],
		['Alpha b', 'b'],
		['Beta a', 'a'],
	]) {
		const doc = em.create(Doc, { title, tenant, folderId: folder.id });
		await em.flush();
		ids[title] = doc.id;
	}
	ids.folder = folder.id;
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	state.tenant = 'a';
	state.touched = [];
	state.exported = [];
});

const json = async (res: Response) => {
	expect(res.status).toBe(200);
	return res.json();
};

describe('ctx.scope is ANDed into every read', () => {
	it('list rows and the count', async () => {
		const body = await json(await app.post('/docs/list'));
		expect(body.data.map((r: any) => r.title).sort()).toEqual(['Alpha a', 'Beta a']);
		expect(body.pagination.total).toBe(2);
	});

	it('findById', async () => {
		expect((await app.get(`/docs/${ids['Alpha a']}`)).status).toBe(200);
		expect((await app.get(`/docs/${ids['Alpha b']}`)).status).toBe(404);
	});

	it('findManyById (the records of a bulk action)', async () => {
		const res = await app.post('/docs/actions', {
			action: 'touch',
			data: { recordIds: [ids['Alpha a'], ids['Alpha b']] },
		});
		expect(res.status).toBe(200);
		expect(state.touched).toEqual(['Alpha a']);
	});

	it('bulk delete skips the records out of scope', async () => {
		const em = app.panel.getEm().fork();
		const extra = em.create(Doc, { title: 'Gamma b', tenant: 'b' });
		await em.flush();
		const res = await app.post('/docs/bulk-delete', { ids: [extra.id] });
		expect(res.status).toBe(404);
		expect(await app.panel.getEm().fork().findOne(Doc, { id: extra.id })).not.toBeNull();
	});

	it('relation lists', async () => {
		const body = await json(await app.post(`/folders/${ids.folder}/relations/docs/list`));
		expect(body.data.map((r: any) => r.title).sort()).toEqual(['Alpha a', 'Beta a']);
		expect(body.pagination.total).toBe(2);
	});

	it('global search', async () => {
		const body = await json(await app.post('/global-search', { query: 'Alpha' }));
		expect(body.docs.results.map((r: any) => r.record.title)).toEqual(['Alpha a']);
	});

	it('export (the list and the selected rows)', async () => {
		expect((await app.post('/docs/export', { format: 'csv' })).status).toBe(200);
		expect(state.exported).toEqual(['Alpha a', 'Beta a']);
		const selected = await app.post('/docs/export', { format: 'csv', recordIds: [ids['Alpha a'], ids['Alpha b']] });
		expect(selected.status).toBe(200);
		expect(state.exported).toEqual(['Alpha a']);
	});

	it('a ctx.scope with an undefined value refuses the read instead of widening it', async () => {
		state.tenant = undefined;
		expect((await app.post('/docs/list')).status).toBe(500);
		expect((await app.get(`/docs/${ids['Alpha b']}`)).status).toBe(500);
	});

	it('the client cannot send a scope', async () => {
		state.tenant = 'b';
		const body = await json(await app.post('/docs/list', { scope: { tenant: 'a' } }));
		const listed = body.data.map((r: any) => r.title);
		expect(listed).toContain('Alpha b');
		expect(listed).not.toContain('Alpha a');
	});
});

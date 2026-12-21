import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, TableBuilder, TextColumn, TextInput } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * When the panel's `dataFilter` removed rows from a list page, `pagination.total` was set to
 * the rows left on that page (wrong for every other page, and `pages`/`hasNext` stale). The
 * total now stays the stored count and the answer says `totalIsApproximate: true`: a
 * `dataFilter` cannot be pushed into the query (scope rows with `ctx.scope` instead).
 */
const Row = new EntitySchema<any>({
	name: 'Row',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		parentId: { type: 'number', nullable: true },
	} as any,
});
const Parent = new EntitySchema<any>({
	name: 'Parent',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
	} as any,
});

class RowResource extends BaseResource {
	static slug = 'rows';
	static entity = Row;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
}
class ParentResource extends BaseResource {
	static slug = 'parents';
	static entity = Parent;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static relations() {
		return [{ name: 'rows', resource: RowResource, localKey: 'id', foreignKey: 'parentId' }] as any;
	}
}

let app: SqlitePanel;
let parentId: number;

beforeAll(async () => {
	app = await startSqlitePanel([Row, Parent], [RowResource, ParentResource], panel => {
		panel.registerDataFilterHook((records, slug) =>
			slug === 'rows' ? records.filter(r => !String(r.name).startsWith('x')) : records,
		);
	});
	const em = app.panel.getEm().fork();
	const parent = em.create(Parent, { name: 'P' });
	await em.flush();
	parentId = parent.id;
	for (let i = 0; i < 12; i++) em.create(Row, { name: i % 4 === 0 ? `x${i}` : `r${i}`, parentId });
	await em.flush();
});

afterAll(async () => {
	await app.close();
});

describe('the list total after dataFilter', () => {
	it('stays the stored count and is marked approximate', async () => {
		const body = await (await app.post('/rows/list', { perPage: 5 })).json();
		expect(body.data).toHaveLength(3); // 2 of the first 5 start with x
		expect(body.pagination.total).toBe(12);
		expect(body.pagination.pages).toBe(3);
		expect(body.pagination.hasNext).toBe(true);
		expect(body.totalIsApproximate).toBe(true);
	});

	it('is not marked when dataFilter kept every row', async () => {
		const body = await (await app.post('/parents/list')).json();
		expect(body.totalIsApproximate).toBeUndefined();
	});

	it('the same for a relation list', async () => {
		const body = await (await app.post(`/parents/${parentId}/relations/rows/list`, { perPage: 5 })).json();
		expect(body.pagination.total).toBe(12);
		expect(body.totalIsApproximate).toBe(true);
	});
});

import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	BaseResource,
	BulkAction,
	FormBuilder,
	MikroOrmAdapter,
	Panel,
	TableBuilder,
	TextColumn,
	TextInput,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * Loading selected records in one query (bulk delete, bulk actions, export selected):
 * one malformed id (a query error on Postgres/MongoDB) returned no records at all, and
 * a resource whose key is not named `id` found none.
 */
const Gadget = new EntitySchema<any>({
	name: 'Gadget',
	properties: {
		code: { type: 'string', primary: true },
		name: { type: 'string' },
	} as any,
});

class GadgetResource extends BaseResource {
	static slug = 'gadgets';
	static entity = Gadget;
	static form() {
		return FormBuilder.make().schema([TextInput.make('code'), TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('code'), TextColumn.make('name')])
			.bulkActions([BulkAction.make('csv').exportsTo('csv')]);
	}
}

let panel: Panel;
let baseUrl: string;
let exportedNames: string[] = [];

beforeAll(async () => {
	const adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Gadget, Author], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([GadgetResource]);
	panel.registerExporter('csv', rows => {
		exportedNames = rows.map((r: any) => r.name);
		return { content: '', contentType: 'text/csv', filename: 'g.csv' };
	});
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const em = panel.getOrm().em.fork();
	await em.insertMany(Gadget, [
		{ code: 'g-1', name: 'One' },
		{ code: 'g-2', name: 'Two' },
	]);
	await em.insertMany(Author, [{ name: 'Ann', email: 'a@x.io' }]);
});

afterAll(async () => {
	await panel.stop({ closeDatabase: true });
});

describe('loading selected records by id', () => {
	it('finds records of a resource keyed on another name than id', async () => {
		const res = await fetch(`${baseUrl}/gadgets/export`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ format: 'csv', action: 'csv', recordIds: ['g-2', 'g-1'] }),
		});
		expect(res.status).toBe(200);
		expect(exportedNames).toEqual(['Two', 'One']);
	});

	it('skips a malformed id instead of losing the whole batch', async () => {
		const orm = panel.getOrm();
		const adapter = new MikroOrmAdapter(orm, Author);
		const realFind = orm.em.find.bind(orm.em);
		// Postgres/MongoDB refuse the whole query when one id has the wrong format
		const spy = vi.spyOn(orm.em, 'find').mockImplementation(async (entity: any, where: any, ...rest: any[]) => {
			const ids = where?.id?.$in ?? (where?.id !== undefined ? [where.id] : []);
			if (ids.some((id: unknown) => typeof id !== 'number'))
				throw new Error('invalid input syntax for type integer');
			return realFind(entity, where, ...rest);
		});
		try {
			const rows = await adapter.findByIds([1, 'abc']);
			expect(rows.map((r: any) => r.name)).toEqual(['Ann']);
		} finally {
			spy.mockRestore();
		}
	});
});

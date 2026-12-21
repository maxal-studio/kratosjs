import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, BulkAction, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * Export used the full table's columns: a column a plugin hides from the user
 * (tableSchemaFilter, e.g. the permissions plugin) still got its header, and with
 * selected ids its values were kept too. Table and global search also matched on a
 * hidden column, so substring searches could reveal its values.
 */
class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static recordTitleAttribute = 'name';
	static globallySearchableAttributes = ['name', 'email'];
	static form() {
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('name').searchable(), TextColumn.make('email').searchable()])
			.bulkActions([BulkAction.make('csv').exportsTo('csv')]);
	}
}

/** Its record title is a column the user's table hides. */
class ContactResource extends BaseResource {
	static slug = 'contacts';
	static entity = Author;
	static recordTitleAttribute = 'email';
	static globallySearchableAttributes = ['name'];
	static form() {
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name'), TextColumn.make('email')]);
	}
}

/** A title function reading a hidden column. */
class PersonResource extends ContactResource {
	static slug = 'people';
	static recordTitleAttribute = (record: any) => `${record.name} <${record.email ?? '?'}>`;
}

let panel: Panel;
let baseUrl: string;
let exported: { columns: string[]; keys: string[] } | undefined;

beforeAll(async () => {
	const adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Author], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource, ContactResource, PersonResource]);
	panel.registerTableSchemaFilterHook(async schema => ({
		...schema,
		columns: schema.columns.filter((c: any) => c.name !== 'email'),
	}));
	panel.registerExporter('csv', (rows, columns) => {
		exported = {
			columns: columns.map((c: any) => c.name),
			keys: [...new Set(rows.flatMap((r: any) => Object.keys(r)))],
		};
		return { content: '', contentType: 'text/csv', filename: 'a.csv' };
	});
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	await panel
		.getOrm()
		.em.fork()
		.insertMany(Author, [{ name: 'Ann', email: 'ann@x.io' }]);
});

afterAll(async () => {
	await panel.stop({ closeDatabase: true });
});

const post = (path: string, body: unknown) =>
	fetch(`${baseUrl}${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});

describe('export leaves out columns hidden from the user', () => {
	it.each([
		['all rows', { format: 'csv', action: 'csv' }],
		['selected ids', { format: 'csv', action: 'csv', recordIds: ['1'] }],
	])('%s', async (_label, body) => {
		exported = undefined;
		expect((await post('/authors/export', body)).status).toBe(200);
		expect(exported?.columns).toEqual(['name']);
		expect(exported?.keys).not.toContain('email');
	});
});

describe('search leaves out columns hidden from the user', () => {
	it('table search does not match a hidden column', async () => {
		const byName = await (await post('/authors/list', { search: 'Ann' })).json();
		expect(byName.data).toHaveLength(1);
		const byEmail = await (await post('/authors/list', { search: 'ann@x' })).json();
		expect(byEmail.data).toHaveLength(0);
	});

	it('global search does not match a hidden column', async () => {
		const res = await post('/global-search', { query: 'ann@x' });
		expect(res.status).toBe(200);
		expect(JSON.stringify(await res.json())).not.toContain('Ann');
	});
});

describe('global search titles leave out columns hidden from the user (wave 6)', () => {
	it('a recordTitleAttribute that names a hidden column is not used', async () => {
		const body = await (await post('/global-search', { query: 'Ann' })).json();
		expect(body.contacts.results).toHaveLength(1);
		expect(JSON.stringify(body.contacts)).not.toContain('ann@x.io');
	});

	it('a title function does not get the hidden column', async () => {
		const body = await (await post('/global-search', { query: 'Ann' })).json();
		expect(body.people.results[0].title).toBe('Ann <?>');
	});
});

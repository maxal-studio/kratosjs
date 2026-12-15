import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Panel, Repeater, TableBuilder, TextColumn, TextInput, Textarea } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

const Doc = new EntitySchema<any>({
	name: 'Doc',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		items: { type: 'json', nullable: true },
		raw: { type: 'json', nullable: true },
	} as any,
});

class DocResource extends BaseResource {
	static slug = 'docs';
	static entity = Doc;
	static form() {
		return FormBuilder.make().schema([
			TextInput.make('title'),
			Repeater.make('items').schema([
				TextInput.make('name'),
				Repeater.make('tags').schema([TextInput.make('label')]),
			]),
			Textarea.make('raw'),
		]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
}

let adapter: InMemoryHttpAdapter;
let api: string;
beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	await Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Doc], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([DocResource])
		.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
});
afterAll(() => adapter.close());

const post = (path: string, body: unknown) =>
	fetch(api + path, {
		method: 'POST',
		headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
		body: JSON.stringify(body),
	});

describe('JSON columns through a form', () => {
	it('a Repeater stores only the fields its rows declare, nested repeaters too', async () => {
		const res = await post('/docs', {
			title: 'one',
			items: [{ name: 'a', isAdmin: true, tags: [{ label: 'x', price: 0 }] }, { name: 'b' }],
		});
		expect(res.status).toBe(201);
		const stored = (await (await fetch(`${api}/docs/${(await res.json()).data.id}`)).json()).data;
		expect(stored.items).toEqual([{ name: 'a', tags: [{ label: 'x' }] }, { name: 'b' }]);
	});

	it('refuses a Repeater value that is not a list of objects', async () => {
		expect((await post('/docs', { title: 'two', items: 'nope' })).status).toBe(400);
		expect((await post('/docs', { title: 'three', items: ['a'] })).status).toBe(400);
	});

	it('a Textarea on a JSON column stores the text as a JSON string', async () => {
		const res = await post('/docs', { title: 'four', raw: '{"a":1}' });
		expect((await res.json()).data.raw).toBe('{"a":1}');
	});
});

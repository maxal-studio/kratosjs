import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * F8: list queries loaded every column (`select t.*`), also large text the table never
 * shows, and the answer then dropped all but the columns. A list now selects the
 * columns, `extraFields`, the key and the populated relations.
 */
const Writer = new EntitySchema<any>({
	name: 'Writer',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		bio: { type: 'text', nullable: true },
	} as any,
});

const Article = new EntitySchema<any>({
	name: 'Article',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		slug: { type: 'string' },
		content: { type: 'text', nullable: true },
		secretNotes: { type: 'text', nullable: true, lazy: true },
		writer: { kind: 'm:1', entity: () => Writer, nullable: true },
	} as any,
});

class ArticleResource extends BaseResource {
	static slug = 'articles';
	static entity = Article;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.populate([{ path: 'writer', select: 'name' }])
			.extraFields(['slug'])
			.columns([
				TextColumn.make('title').formatStateUsing((v, row) => `${v} (${row.slug})`),
				TextColumn.make('writer'),
				TextColumn.make('secretNotes'),
				TextColumn.make('wordCount'), // not stored: filled by a formatter or left empty
			]);
	}
}

const queries: string[] = [];
let panel: Panel;
let baseUrl: string;

beforeAll(async () => {
	const adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{
				driver: SqliteDriver,
				dbName: ':memory:',
				entities: [Writer, Article],
				allowGlobalContext: true,
				debug: ['query'],
				// eslint-disable-next-line no-control-regex
				logger: (message: string) => queries.push(message.replace(/\x1B\[[0-9;]*m/g, '')),
			},
			{ migrate: false, updateSchema: true },
		)
		.resources([ArticleResource]);
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const em = panel.getOrm().em.fork();
	const writer = em.create(Writer, { name: 'Ann', bio: 'x'.repeat(10_000) });
	em.create(Article, { title: 'Hello', slug: 'hello', content: 'y'.repeat(50_000), secretNotes: 's', writer });
	await em.flush();
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

beforeEach(() => {
	queries.length = 0;
});

describe('list projection (F8)', () => {
	it('selects only the columns, extraFields, key and populated relation', async () => {
		const res = await fetch(`${baseUrl}/articles/list`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: '{}',
		});
		const body = await res.json();
		expect(res.status).toBe(200);
		expect(body.data).toEqual([
			{ id: 1, _id: 1, title: 'Hello (hello)', slug: 'hello', writer: { id: 1, _id: 1, name: 'Ann' } },
		]);

		const list = queries.find(q => /^\[query\] select .* from `article`/.test(q))!;
		expect(list).toBeDefined();
		expect(list).not.toContain('`a0`.*');
		expect(list).not.toContain('`content`');
		expect(list).not.toContain('`secret_notes`');
		expect(list).toContain('`a0`.`title`');
		expect(list).toContain('`a0`.`slug`');
		// The populated writer: its key and `select` only
		expect(list).not.toContain('`bio`');
		expect(list).toContain('`name`');
	});
});

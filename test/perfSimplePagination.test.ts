import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author, Post } from './entities.sql';

/**
 * F9: every list page ran a count query (with populate joins, earlier). The count no longer
 * joins populated relations, and a table with `simplePagination()` runs no count at all:
 * one row more than the page tells whether there is a next one.
 */
class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make()
			.simplePagination()
			.paginate(2)
			.columns([TextColumn.make('name')]);
	}
}

class PostResource extends BaseResource {
	static slug = 'posts';
	static entity = Post;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.populate([{ path: 'author', select: 'name' }])
			.columns([TextColumn.make('title'), TextColumn.make('author')]);
	}
}

const queries: string[] = [];
let panel: Panel;
let baseUrl: string;
const list = async (slug: string, body: unknown) =>
	(
		await fetch(`${baseUrl}/${slug}/list`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		})
	).json();

beforeAll(async () => {
	const adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{
				driver: SqliteDriver,
				dbName: ':memory:',
				entities: [Author, Post],
				allowGlobalContext: true,
				debug: ['query'],
				// eslint-disable-next-line no-control-regex
				logger: (message: string) => queries.push(message.replace(/\x1B\[[0-9;]*m/g, '')),
			},
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource, PostResource]);
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const em = panel.getOrm().em.fork();
	const authors = ['Ann', 'Bob', 'Cid', 'Dee', 'Eve'].map(name => em.create(Author, { name, email: `${name}@x.io` }));
	authors.forEach((author, i) => em.create(Post, { title: `P${i}`, author }));
	await em.flush();
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

beforeEach(() => {
	queries.length = 0;
});

const selects = () => queries.filter(q => /^\[query\] select\b/i.test(q));

describe('list counting (F9)', () => {
	it('a simplePagination table runs no count query', async () => {
		const first = await list('authors', { page: 1, perPage: 2 });
		expect(first.data.map((r: any) => r.name)).toEqual(['Ann', 'Bob']);
		expect(first.pagination).toMatchObject({ page: 1, hasNext: true, hasPrev: false, counted: false });
		expect(selects()).toHaveLength(1);
		expect(selects()[0]).not.toMatch(/count\(/);

		const last = await list('authors', { page: 3, perPage: 2 });
		expect(last.data.map((r: any) => r.name)).toEqual(['Eve']);
		expect(last.pagination).toMatchObject({ page: 3, hasNext: false, hasPrev: true, total: 5 });
	});

	it('the table schema says so (the client shows previous/next only)', async () => {
		const schema = await (await fetch(`${baseUrl}/authors/schema/table`)).json();
		expect(schema.schema.simplePagination).toBe(true);
	});

	it('a counted table counts without joining populated relations', async () => {
		const result = await list('posts', { page: 1, perPage: 2 });
		expect(result.pagination).toMatchObject({ total: 5, pages: 3, hasNext: true });
		const count = selects().find(q => /count\(/.test(q))!;
		expect(count).toBeDefined();
		expect(count).not.toMatch(/join/i);
	});
});

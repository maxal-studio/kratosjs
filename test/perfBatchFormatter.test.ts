import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput, getRequestContext } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author, Post } from './entities.sql';

/**
 * F11: a value that needs a query (a count of related records) could only be computed in
 * `formatStateUsing`, once per row: a page of 25 rows ran 25 queries. `formatStatesUsing`
 * formats the column for the whole page in one call (one grouped query).
 */
const queries: string[] = [];
const selects = () => queries.filter(q => /^\[query\] select\b/i.test(q));

class PerRowResource extends BaseResource {
	static slug = 'authors-per-row';
	static entity = Author;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([
			TextColumn.make('name'),
			TextColumn.make('postCount').formatStateUsing(async (_v, row) =>
				getRequestContext()!.em!.count(Post, { author: row.id }),
			),
		]);
	}
}

class BatchedResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([
			TextColumn.make('name').formatStateUsing(v => String(v).toUpperCase()),
			TextColumn.make('postCount').formatStatesUsing(async rows => {
				const em = getRequestContext()!.em!;
				const counted: Array<{ author: number; n: number }> = await em.getConnection().execute(
					`select author_id as author, count(*) as n from post where author_id in (${rows.map(() => '?').join(',')}) group by author_id`,
					rows.map(r => r.id),
				);
				return new Map(counted.map(c => [c.author, Number(c.n)]));
			}),
			// An array, in row order; sees the values of the columns before it
			TextColumn.make('label').formatStatesUsing(rows => rows.map(r => `${r.name}:${r.postCount ?? 0}`)),
		]);
	}
}

let panel: Panel;
let baseUrl: string;
const list = async (slug: string) =>
	(
		await fetch(`${baseUrl}/${slug}/list`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ perPage: 10 }),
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
		.resources([PerRowResource, BatchedResource]);
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const em = panel.getOrm().em.fork();
	const authors = Array.from({ length: 10 }, (_, i) => em.create(Author, { name: `a${i}`, email: `${i}@x.io` }));
	authors.forEach((author, i) => {
		for (let p = 0; p < i % 3; p++) em.create(Post, { title: `p${i}-${p}`, author });
	});
	await em.flush();
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

beforeEach(() => {
	queries.length = 0;
});

describe('page formatters (F11)', () => {
	it('formatStateUsing with a query runs one query per row', async () => {
		const body = await list('authors-per-row');
		expect(body.data.map((r: any) => r.postCount)).toEqual([0, 1, 2, 0, 1, 2, 0, 1, 2, 0]);
		expect(selects()).toHaveLength(2 + 10); // rows + count + one per row
	});

	it('formatStatesUsing formats the page with one call', async () => {
		const body = await list('authors');
		expect(body.data.map((r: any) => r.postCount)).toEqual([
			undefined,
			1,
			2,
			undefined,
			1,
			2,
			undefined,
			1,
			2,
			undefined,
		]);
		expect(body.data[2].label).toBe('A2:2');
		expect(selects()).toHaveLength(2 + 1);
	});
});

import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	Action,
	BaseResource,
	BulkAction,
	FormBuilder,
	Panel,
	TableBuilder,
	TextColumn,
	TextInput,
	type ResourceHooks,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author, Post } from './entities.sql';

/**
 * F17: bulk delete, bulk actions and "export selected" loaded the selected records one
 * `findById` at a time (one query per record) and then loaded them all again. A resource
 * without find hooks now loads them in one query; with find hooks (written for one
 * record) each id still goes through them.
 */
const queries: string[] = [];
const selects = () => queries.filter(q => /^\[query\] select\b/i.test(q));

class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('name'), TextColumn.make('email')])
			.bulkActions([BulkAction.make('touch'), BulkAction.make('csv').exportsTo('csv')]);
	}
	static actions() {
		return {
			touch: async ({ records }: any) => ({ success: true, data: records.map((r: any) => r.name) }),
		};
	}
}

const findHookSeen: string[] = [];
class PostResource extends BaseResource {
	static slug = 'posts';
	static entity = Post;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
	static hooks(): ResourceHooks {
		return {
			beforeFindById: [
				async ctx => {
					findHookSeen.push(ctx.input.ids![0]);
					// The app hides post 2 from everyone
					if (ctx.input.ids![0] === '2') ctx.input.ids = ['-1'];
				},
			],
		};
	}
}

let panel: Panel;
let baseUrl: string;
const post = async (path: string, body: unknown) => {
	const res = await fetch(`${baseUrl}${path}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});
	const text = await res.text();
	return { status: res.status, text, body: text.startsWith('{') ? JSON.parse(text) : undefined };
};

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
	panel.registerExporter('csv', rows => ({
		content: rows.map(r => r.name).join('\n'),
		contentType: 'text/csv',
		filename: 'a.csv',
	}));
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const em = panel.getOrm().em.fork();
	await em.insertMany(
		Author,
		Array.from({ length: 20 }, (_, i) => ({ name: `A${i + 1}`, email: `a${i + 1}@x.io` })),
	);
	await em.insertMany(Post, [{ title: 'one' }, { title: 'two' }, { title: 'three' }]);
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

beforeEach(() => {
	queries.length = 0;
	findHookSeen.length = 0;
});

const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));

describe('batched record loading (F17)', () => {
	it('a bulk action loads 10 selected records with one query', async () => {
		const res = await post('/authors/actions', { action: 'touch', data: { recordIds: ids(1, 10) } });
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual(ids(1, 10).map(i => `A${i}`));
		expect(selects()).toHaveLength(1);
	});

	it('export of 5 selected records runs one query', async () => {
		const res = await post('/authors/export', { format: 'csv', action: 'csv', recordIds: ['3', '1', '99', '2'] });
		expect(res.status).toBe(200);
		expect(res.text).toBe('A3\nA1\nA2');
		expect(selects()).toHaveLength(1);
	});

	it('bulk delete of 10 records runs one select and one delete', async () => {
		const res = await post('/authors/bulk-delete', { ids: ids(11, 20) });
		expect(res.status).toBe(200);
		expect(res.body.deleted).toHaveLength(10);
		expect(selects()).toHaveLength(1);
		expect(queries.filter(q => /^\[query\] delete\b/i.test(q))).toHaveLength(1);
		expect(await panel.getOrm().em.fork().count(Author, {})).toBe(10);
	});

	it('with find hooks, each id still goes through them', async () => {
		const res = await post('/posts/bulk-delete', { ids: ['1', '2', '3'] });
		expect(res.status).toBe(200);
		expect(findHookSeen.sort()).toEqual(['1', '2', '3']);
		// Post 2 is hidden by the hook: not deleted
		expect(res.body.deleted).toEqual(['1', '3']);
		expect(await panel.getOrm().em.fork().count(Post, {})).toBe(1);
	});
});

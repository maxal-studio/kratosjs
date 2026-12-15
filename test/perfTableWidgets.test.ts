import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	BaseResource,
	FormBuilder,
	Panel,
	SelectFilter,
	StatsWidget,
	TableBuilder,
	TextColumn,
	TextInput,
	getRequestContext,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * F1: every list request (each page, sort, refresh) computed every table widget. Widgets
 * now have their own request, POST /:resource/widgets, with the list's filters.
 */
let runs = 0;

class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('name').searchable(), TextColumn.make('email')])
			.filters([SelectFilter.make('active').options({ true: 'Yes', false: 'No' })]);
	}
	static widgets() {
		const filtered = (name: string) =>
			StatsWidget.make(name).render(async (em, entity) => {
				runs++;
				const ctx = getRequestContext();
				const where =
					ctx?.databaseAdapter && ctx.listParams
						? await ctx.databaseAdapter.buildFiltersQuery(ctx.listParams)
						: {};
				return em.count(entity, where);
			});
		return [
			filtered('authors_matching'),
			filtered('authors_secret'),
			StatsWidget.make('authors_broken').render(async () => {
				runs++;
				throw new Error('boom');
			}),
		];
	}
	static hooks() {
		return {
			beforeList: [
				async (ctx: any) => {
					// An app scope applied in beforeList reaches the widgets too
					ctx.input.params = { ...ctx.input.params, filters: { ...ctx.input.params.filters, age: 30 } };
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
	return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
	const adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Author], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource]);
	panel.registerTableSchemaFilterHook(async schema => ({
		...schema,
		widgets: (schema.widgets ?? []).filter((w: any) => w.name !== 'authors_secret'),
	}));
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const em = panel.getOrm().em.fork();
	await em.insertMany(Author, [
		{ name: 'Ann', email: 'a@x.io', active: true, age: 30 },
		{ name: 'Bob', email: 'b@x.io', active: false, age: 30 },
		{ name: 'Cid', email: 'c@x.io', active: true, age: 30 },
		{ name: 'Dan', email: 'd@x.io', active: true, age: 40 },
	]);
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

beforeEach(() => {
	runs = 0;
});

describe('table widgets (F1)', () => {
	it('a list request computes no widget', async () => {
		const res = await post('/authors/list', { page: 1, perPage: 2 });
		expect(res.status).toBe(200);
		expect(res.body.data).toHaveLength(2);
		expect(res.body).not.toHaveProperty('widgets');
		expect(runs).toBe(0);
	});

	it("POST /:resource/widgets computes the user's widgets with the list's filters and hooks", async () => {
		const res = await post('/authors/widgets', { filters: { active: true }, page: 2, sort: 'name' });
		expect(res.status).toBe(200);
		// active + the beforeList scope (age 30): Ann and Cid; the hidden widget does not run
		expect(res.body.widgets).toEqual({ authors_matching: 2, authors_broken: null });
		expect(runs).toBe(2);
	});

	it('runs only the widgets named in the request', async () => {
		const res = await post('/authors/widgets', { names: ['authors_matching', 'authors_secret'], search: 'an' });
		expect(res.body.widgets).toEqual({ authors_matching: 1 });
		expect(runs).toBe(1);
	});

	it('refuses filters the table does not declare, like the list', async () => {
		const res = await post('/authors/widgets', { filters: { password: 'x' } });
		expect(res.status).toBe(400);
		expect(runs).toBe(0);
	});
});

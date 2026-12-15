import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	BaseResource,
	FormBuilder,
	Page,
	Panel,
	StatsWidget,
	TableBuilder,
	TextColumn,
	TextInput,
	WidgetBlock,
	getRequestContext,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author, Post } from './entities.sql';

/**
 * F25 / F18: one request built a resource's form() and table() several times (the
 * Resource instance, then again for formatters, again for metadata flags), and a page
 * called every resource's widgets() once per widget block. Each is now built at most
 * once per request (a form may depend on the user and the locale, so nothing is kept
 * across requests).
 */
const calls = { form: 0, table: 0, widgets: 0, postWidgets: 0 };

class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static form() {
		calls.form++;
		const locale = getRequestContext()?.activeLocale;
		return FormBuilder.make().schema([
			TextInput.make('name').label(locale === 'sq' ? 'Emri' : 'Name'),
			TextInput.make('email').formatStateUsing(v => (typeof v === 'string' ? v.toLowerCase() : v)),
		]);
	}
	static table() {
		calls.table++;
		return TableBuilder.make().columns([
			TextColumn.make('name').formatStateUsing(v => `~${v}`),
			TextColumn.make('email'),
		]);
	}
	static widgets() {
		calls.widgets++;
		return [
			StatsWidget.make('authors_total').render(async (em, entity) => em.count(entity, {})),
			StatsWidget.make('authors_again').render(async (em, entity) => em.count(entity, {})),
		];
	}
}

class PostResource extends BaseResource {
	static slug = 'posts';
	static entity = Post;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
	static widgets() {
		calls.postWidgets++;
		return [StatsWidget.make('posts_total').render(async (em, entity) => em.count(entity, {}))];
	}
}

class DashboardPage extends Page {
	static slug = 'dashboard';
	static label = 'Dashboard';
	static async blocks() {
		return [
			WidgetBlock.make(StatsWidget.make('authors_total')),
			WidgetBlock.make(StatsWidget.make('authors_again')),
			WidgetBlock.make(StatsWidget.make('posts_total')),
			WidgetBlock.make(StatsWidget.make('posts_total')),
		];
	}
}

let panel: Panel;
let baseUrl: string;

const post = (path: string, body: unknown, method = 'POST') =>
	fetch(`${baseUrl}${path}`, {
		method,
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	});

beforeAll(async () => {
	const adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.i18n({ locales: ['en', 'sq'], defaultLocale: 'en' })
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Author, Post], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource, PostResource])
		.pages([DashboardPage]);
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	await panel.getOrm().em.fork().insert(Author, { name: 'Ann', email: 'ann@example.com' });
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

beforeEach(() => {
	calls.form = calls.table = calls.widgets = calls.postWidgets = 0;
});

describe('resource builds per request (F25)', () => {
	it('builds the form once to create a record (and no table)', async () => {
		const res = await post('/authors', { name: 'Bob', email: 'BOB@example.com' });
		expect(res.status).toBe(201);
		expect((await res.json()).data.email).toBe('bob@example.com');
		expect(calls).toMatchObject({ form: 1, table: 0 });
	});

	it('builds the form once to open a record', async () => {
		const res = await fetch(`${baseUrl}/authors/1`);
		expect(res.status).toBe(200);
		expect(calls).toMatchObject({ form: 1, table: 0 });
	});

	it('builds the form once to update a record', async () => {
		const res = await post('/authors/update/1', { name: 'Ann B', email: 'ANN@example.com' });
		expect(res.status).toBe(200);
		expect((await res.json()).data.email).toBe('ann@example.com');
		expect(calls).toMatchObject({ form: 1, table: 0 });
	});

	it('builds the table once (and no form) to list', async () => {
		const res = await post('/authors/list', {});
		expect(res.status).toBe(200);
		expect((await res.json()).data[0].name).toMatch(/^~/);
		expect(calls).toMatchObject({ form: 0, table: 1 });
	});

	it('builds each resource once for the navigation metadata', async () => {
		const res = await fetch(`${baseUrl}/meta`);
		const meta = await res.json();
		expect(meta.resources.find((r: any) => r.slug === 'authors')).toMatchObject({ hasForm: true, hasTable: true });
		expect(calls).toMatchObject({ form: 1, table: 1 });
	});

	it('still builds per request, in the request locale', async () => {
		const en = await (await fetch(`${baseUrl}/authors/schema/form`)).json();
		const sq = await (await fetch(`${baseUrl}/authors/schema/form?locale=sq`)).json();
		expect(en.schema.components[0].label).toBe('Name');
		expect(sq.schema.components[0].label).toBe('Emri');
		expect(calls.form).toBe(2);
	});
});

describe('page widgets (F18)', () => {
	it("runs each resource's widgets() once for a page, whatever the number of widget blocks", async () => {
		const res = await fetch(`${baseUrl}/pages/dashboard`);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.widgetData).toEqual({ authors_total: 2, authors_again: 2, posts_total: 0 });
		expect(calls.widgets).toBe(1);
		expect(calls.postWidgets).toBe(1);
	});
});

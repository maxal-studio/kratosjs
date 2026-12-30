import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	Action,
	BaseResource,
	FormBuilder,
	Page,
	Panel,
	TableBuilder,
	TextColumn,
	TextInput,
	getRequestContext,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { getLogger } from '../src/http/logger';
import { Author, Post } from './entities.sql';

/**
 * F15: every `/meta/badges` request (the client refetches after each save) built every
 * resource's form and table for the navigation flags and recomputed every badge. Badges
 * now build no form or table, can be asked for one by one, and a class may keep its badge
 * for `navigationBadgeTtl` seconds (a write to that resource drops it).
 */
const calls = { form: 0, table: 0, authorBadge: 0, postBadge: 0, pageBadge: 0 };

class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static navigationBadgeTtl = 60;
	static async getNavigationBadge() {
		calls.authorBadge++;
		const count = await getRequestContext()!.em!.count(Author, {});
		return { value: count, color: 'blue' };
	}
	static form() {
		calls.form++;
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
	}
	static table() {
		calls.table++;
		return TableBuilder.make()
			.columns([TextColumn.make('name')])
			.headerActions([
				Action.make('named').action(async () => ({ refreshBadges: ['posts', 'inbox', 'not-seen'] })),
				Action.make('all').action(async () => ({ refreshBadges: true })),
			]);
	}
}

class PostResource extends BaseResource {
	static slug = 'posts';
	static entity = Post;
	static async getNavigationBadge() {
		calls.postBadge++;
		return { value: await getRequestContext()!.em!.count(Post, {}) };
	}
	static form() {
		calls.form++;
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		calls.table++;
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
}

class InboxPage extends Page {
	static slug = 'inbox';
	static label = 'Inbox';
	static async getNavigationBadge() {
		calls.pageBadge++;
		return { value: 'New' };
	}
}

let panel: Panel;
let baseUrl: string;
const badges = async (query = '', locale = 'en') =>
	(await fetch(`${baseUrl}/meta/badges${query}`, { headers: { 'X-KratosJs-Locale': locale } })).json();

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
		.pages([InboxPage]);
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

beforeEach(() => {
	for (const key of Object.keys(calls) as Array<keyof typeof calls>) calls[key] = 0;
	(panel as any).invalidateNavigationBadges?.(); // (optional: the test also runs against v3)
});

describe('navigation badges (F15)', () => {
	it('builds no form or table', async () => {
		const body = await badges();
		expect(body).toEqual({
			resources: { authors: { value: 0, color: 'blue' }, posts: { value: 0 } },
			pages: { inbox: { value: 'New' } },
		});
		expect(calls).toMatchObject({ form: 0, table: 0 });

		// /meta still has the flags
		const meta = await (await fetch(`${baseUrl}/meta`)).json();
		expect(meta.resources.find((r: any) => r.slug === 'authors')).toMatchObject({ hasForm: true, hasTable: true });
	});

	it('answers only the badges asked for', async () => {
		const body = await badges('?resources=posts&pages=');
		expect(body).toEqual({ resources: { posts: { value: 0 } }, pages: {} });
		expect(calls).toMatchObject({ authorBadge: 0, postBadge: 1, pageBadge: 0 });
	});

	it('keeps a badge with navigationBadgeTtl until a write to its resource', async () => {
		await badges();
		await badges();
		expect(calls.authorBadge).toBe(1);
		expect(calls.postBadge).toBe(2); // no TTL: computed every time

		// Per locale
		await badges('', 'sq');
		expect(calls.authorBadge).toBe(2);

		const created = await fetch(`${baseUrl}/authors`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Ann', email: 'a@x.io' }),
		});
		expect(created.status).toBe(201);
		const after = await badges();
		expect(after.resources.authors).toEqual({ value: 1, color: 'blue' });
		expect(calls.authorBadge).toBe(3);
	});

	it('computes a badge again that a write named as changed, on whichever server the page asks', async () => {
		await badges();
		await badges('?changed=authors');
		expect(calls.authorBadge).toBe(2);
		await badges('?changed=*');
		expect(calls.authorBadge).toBe(3);

		const created = await fetch(`${baseUrl}/authors`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Bob', email: 'b@x.io' }),
		});
		expect(created.headers.get('X-KratosJs-Refresh-Badges')).toBe('true');
		expect(created.headers.get('X-KratosJs-Changed-Badges')).toBe('authors');
	});

	it('an action names what changed', async () => {
		const run = (name: string) =>
			fetch(`${baseUrl}/authors/actions`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ action: name, data: { recordIds: [] } }),
			});
		const named = await run('named');
		expect(named.status).toBe(200);
		expect(named.headers.get('X-KratosJs-Refresh-Badges')).toBe('changed');
		expect(named.headers.get('X-KratosJs-Changed-Badges')).toBe('authors,posts,inbox');
		expect(named.headers.get('X-KratosJs-Changed-Badges')).not.toContain('not-seen');
		const all = await run('all');
		expect(all.headers.get('X-KratosJs-Refresh-Badges')).toBe('true');
		expect(all.headers.get('X-KratosJs-Changed-Badges')).toBe('*');
	});

	it('a badge that fails is null, the others are answered', async () => {
		const failing = vi.spyOn(PostResource, 'getNavigationBadge').mockRejectedValue(new Error('no such view'));
		const logged = vi.spyOn(getLogger(), 'error').mockImplementation(() => {});
		const body = await badges();
		expect(body).toMatchObject({
			resources: { authors: { color: 'blue' }, posts: null },
			pages: { inbox: { value: 'New' } },
		});
		expect(logged).toHaveBeenCalledWith(expect.stringContaining('"posts"'), expect.anything());
		failing.mockRestore();
		logged.mockRestore();
	});

	it('/meta tells how often to ask, 30 seconds at least', async () => {
		const every = async (badgesEvery: string | number) => {
			panel.navigation({ badgesEvery });
			return (await (await fetch(`${baseUrl}/meta`)).json()).navigation;
		};
		expect(await every('5m')).toEqual({ badgesEvery: 300 });
		expect(await every(5)).toEqual({ badgesEvery: 30 });
		// (a longer time would overflow the browser's timer, which then runs all the time)
		expect(await every('30d')).toEqual({ badgesEvery: 86_400 });
		panel.navigation({});
		expect((await (await fetch(`${baseUrl}/meta`)).json()).navigation).toBeUndefined();
	});
});

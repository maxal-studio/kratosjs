import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
	BaseResource,
	FormBuilder,
	Panel,
	adminRoute,
	TableBuilder,
	TextColumn,
	TextInput,
	getRequestContext,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * F22: every request forked the ORM's EntityManager up front, also requests that never
 * touch the database (meta, auth, custom routes, static answers). The fork is now made
 * the first time the request uses the entity manager, once per request.
 */
class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
}

let panel: Panel;
let baseUrl: string;
const forks: Array<ReturnType<typeof vi.spyOn>> = [];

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
	panel.route('get', '/ping', adminRoute(panel, { auth: 'optional' }), (_req, reply) => reply.json({ ok: true }));
	panel.route('get', '/twice', adminRoute(panel, { auth: 'optional' }), async (_req, reply) => {
		const em = getRequestContext()!.em!;
		await em.count(Author, {});
		await panel.getEm().count(Author, {});
		// Both resolve to the same request fork
		reply.json({ same: (em as any).getContext() === (panel.getEm() as any).getContext() });
	});
	await panel.start(0);
	baseUrl = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	await panel.getOrm().em.fork().insert(Author, { name: 'Ann', email: 'ann@example.com' });
});

afterAll(async () => {
	forks.forEach(s => s.mockRestore());
	await panel.stop();
	await panel.getOrm().close(true);
});

function countForks() {
	const spy = vi.spyOn(panel.getOrm().em, 'fork');
	forks.push(spy);
	return spy;
}

describe('request entity manager (F22)', () => {
	it('forks nothing for a request that does not use the database', async () => {
		const spy = countForks();
		const res = await fetch(`${baseUrl}/ping`);
		expect(res.status).toBe(200);
		expect(spy).toHaveBeenCalledTimes(0);
		spy.mockRestore();
	});

	it('forks once for a request that queries several times', async () => {
		const spy = countForks();
		const res = await fetch(`${baseUrl}/twice`);
		expect(await res.json()).toEqual({ same: true });
		expect(spy).toHaveBeenCalledTimes(1);
		spy.mockRestore();
	});

	it('gives concurrent requests their own identity map', async () => {
		const list = () =>
			fetch(`${baseUrl}/authors/list`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: '{}',
			});
		const spy = countForks();
		const answers = await Promise.all([list(), list(), list()]);
		expect(answers.map(r => r.status)).toEqual([200, 200, 200]);
		expect(spy).toHaveBeenCalledTimes(3);
		spy.mockRestore();
	});
});

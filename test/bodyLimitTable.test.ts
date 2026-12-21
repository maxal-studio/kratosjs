import { describe, expect, it } from 'vitest';
import { BodyLimitTable, Panel } from '../src';

describe('BodyLimitTable', () => {
	it('matches by method and path, first route wins, default otherwise', () => {
		const table = new BodyLimitTable('1mb');
		table.add({ method: 'POST', path: '/files/:id' });
		table.add({ method: 'POST', path: '/files/big', bodyLimit: '10mb' });
		table.add({ method: 'PUT', path: '/upload', bodyLimit: '20mb', requiresCredentials: true });
		expect(table.limitFor('post', '/files/big')).toBe(1024 * 1024); // /files/:id was first
		expect(table.match('PUT', '/upload')).toEqual({
			limit: 20 * 1024 * 1024,
			requiresCredentials: true,
			body: 'json',
			matched: true,
		});
		expect(table.limitFor('POST', '/upload')).toBe(1024 * 1024);
	});

	it("reports a route's body type (#13)", () => {
		const table = new BodyLimitTable('1mb');
		table.add({ method: 'POST', path: '/contact', body: 'form' });
		expect(table.match('POST', '/contact')).toMatchObject({ body: 'form', matched: true });
		expect(table.match('POST', '/elsewhere')).toMatchObject({ body: 'json', matched: false });
	});

	it('matches paths case-insensitively and with a trailing slash, like Express and @koa/router (#13)', () => {
		const table = new BodyLimitTable('1mb');
		table.add({ method: 'POST', path: '/kratosjs/api/auth/login', bodyLimit: '2kb' });
		for (const path of ['/kratosjs/api/AUTH/Login', '/KRATOSJS/api/auth/login/']) {
			expect(table.match('POST', path)).toMatchObject({ matched: true, limit: 2048, body: 'json' });
		}
	});

	it('does not look up GET or HEAD requests', () => {
		const table = new BodyLimitTable('1mb');
		table.add({ method: 'GET', path: '/report', bodyLimit: '10mb', requiresCredentials: true });
		expect(table.match('GET', '/report')).toEqual({
			limit: 1024 * 1024,
			requiresCredentials: false,
			body: 'json',
			matched: false,
		});
		expect((table as any).routes.size).toBe(0);
	});
});

describe('panel.route() paths', () => {
	it('refuses syntax that adapters read differently', () => {
		const panel = Panel.make('admin');
		const handler = (_req: unknown, reply: any) => reply.json({});
		for (const path of ['/v1/*', '/files/:name?', '/a/(b|c)', '/{id}', '/a+']) {
			expect(() => panel.route('get', path, handler)).toThrow(/literal segments and :name parameters/);
		}
		expect(() => panel.route('get', '/posts/:slug/comments', handler)).not.toThrow();
	});
});

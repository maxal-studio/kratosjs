import { describe, expect, it } from 'vitest';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { Panel, adminRoute } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * KJS-01 (CORS default), KJS-14/KJS-22 (body limits honoured on every adapter,
 * per-route limits via panel.route options).
 */
describe('panel.http() options and per-route body limits', () => {
	const tableOf = (panel: Panel) => panel.getRouteTable();
	const find = (panel: Panel, method: string, path: string) =>
		tableOf(panel).find(route => route.method === method && route.path === path);

	it('gives the media upload routes the upload limit and leaves other routes on the default', () => {
		const panel = Panel.make('admin');
		expect(find(panel, 'POST', '/kratosjs/api/media/upload')?.bodyLimit).toBe('50mb');
		expect(find(panel, 'POST', '/kratosjs/api/:resource/media/upload')?.bodyLimit).toBe('50mb');
		expect(find(panel, 'POST', '/kratosjs/api/:resource')?.bodyLimit).toBeUndefined();
		expect(find(panel, 'POST', '/kratosjs/api/media/delete')?.bodyLimit).toBeUndefined();
	});

	it('honours uploadBodyLimit', () => {
		const panel = Panel.make('admin').http({ uploadBodyLimit: '12mb' });
		expect(find(panel, 'POST', '/kratosjs/api/media/upload')?.bodyLimit).toBe('12mb');
	});

	it('carries a per-route bodyLimit from panel.route options', () => {
		const panel = Panel.make('admin');
		panel.route('post', '/webhooks/stripe', { bodyLimit: '256kb' }, (_req, reply) => reply.json({ ok: true }));
		panel.route('post', '/plain', (_req, reply) => reply.json({ ok: true }));
		panel.route('post', '/admin-import', adminRoute(panel), { bodyLimit: '20mb' }, (_req, reply) => reply.json({}));
		expect(find(panel, 'POST', '/kratosjs/api/admin-import')?.bodyLimit).toBe('20mb');
		expect(find(panel, 'POST', '/webhooks/stripe')?.bodyLimit).toBe('256kb');
		expect(find(panel, 'POST', '/plain')?.bodyLimit).toBeUndefined();
	});

	it('rejects an unreadable size early', () => {
		const panel = Panel.make('admin');
		expect(() => panel.http({ bodyLimit: '10 megs' })).toThrow(/Invalid byte size/);
		expect(() => panel.route('post', '/x', { bodyLimit: 'lots' }, (_req, reply) => reply.json({}))).toThrow(
			/Invalid byte size/,
		);
	});

	it('passes CORS off and a 1mb default to the adapter unless configured', async () => {
		const adapter = new InMemoryHttpAdapter();
		const seen: any[] = [];
		const init = adapter.init.bind(adapter);
		adapter.init = (ctx: any) => {
			seen.push({ bodyLimit: ctx.bodyLimit, cors: ctx.cors });
			return init(ctx);
		};
		const panel = Panel.make('admin')
			.httpAdapter(adapter)
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [Author] },
				{ migrate: false, updateSchema: true },
			);
		await panel.start(0);
		try {
			expect(seen[0]).toEqual({ bodyLimit: '1mb', cors: false });
			const res = await fetch(`http://127.0.0.1:${adapter.getPort()}/kratosjs/api/meta`, {
				headers: { Origin: 'https://evil.example' },
			});
			expect(res.headers.get('access-control-allow-origin')).toBeNull();
		} finally {
			await adapter.close();
		}
	});
});

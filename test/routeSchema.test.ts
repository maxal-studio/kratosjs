import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { consoleLogger, Panel, rateLimit, type KratosLogger, type RateLimitStore } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

type Line = { level: string; message: string; fields?: Record<string, unknown> };

function memoryLogger(lines: Line[]): KratosLogger {
	const write = (level: string) => (message: string, fields?: Record<string, unknown>) =>
		lines.push({ level, message, fields });
	return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
}

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
	fetch(url, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: JSON.stringify(body),
	});

describe('route schemas, rate limits and OpenAPI', () => {
	let panel: Panel | undefined;
	let baseUrl = '';

	async function start(configure: (panel: Panel) => void): Promise<Panel> {
		const adapter = new InMemoryHttpAdapter();
		panel = Panel.make('api').httpAdapter(adapter).adminClient(false);
		configure(panel);
		await panel.start(0);
		baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
		return panel;
	}

	afterEach(async () => {
		await panel?.stop();
		panel = undefined;
		Panel.make('reset').logger(consoleLogger);
	});

	it('types the handler request from the schema (tsc)', () => {
		const file = path.join(__dirname, 'types/routeSchema.typecheck.ts');
		const tsc = path.join(__dirname, '../node_modules/.bin/tsc');
		const args = ['--noEmit', '--strict', '--module', 'NodeNext', '--moduleResolution', 'NodeNext'];
		execFileSync(tsc, [...args, '--skipLibCheck', '--esModuleInterop', '--target', 'ES2020', file]);
	}, 60_000);

	it('validates params, query and body, and hands the parsed values to the handler', async () => {
		await start(p =>
			p.route(
				'post',
				'/orders/:id',
				{
					schema: {
						params: z.object({ id: z.coerce.number().int() }),
						query: z.object({ dryRun: z.enum(['yes', 'no']).default('no') }),
						body: z.object({ items: z.array(z.object({ qty: z.number().int().positive() })).min(1) }),
					},
				},
				(req, reply) => reply.json({ params: req.params, query: req.query, body: req.body }),
			),
		);
		const ok = await post(`${baseUrl}/orders/42`, { items: [{ qty: 2 }], extra: 'dropped' });
		expect(ok.status).toBe(200);
		expect(await ok.json()).toEqual({ params: { id: 42 }, query: { dryRun: 'no' }, body: { items: [{ qty: 2 }] } });

		const bad = await post(`${baseUrl}/orders/abc?dryRun=maybe`, { items: [{ qty: -1 }] });
		expect(bad.status).toBe(400);
		const body = await bad.json();
		expect(body.code).toBe('validation_failed');
		expect(body.details.issues.map((issue: { in: string; path: string }) => `${issue.in}:${issue.path}`)).toEqual([
			'params:id',
			'query:dryRun',
			'body:items.0.qty',
		]);
	});

	it('sends only what the response schema declares; a mismatch or an undeclared status is a logged 500', async () => {
		const lines: Line[] = [];
		await start(p => {
			p.logger(memoryLogger(lines));
			const User = z.object({ id: z.number(), name: z.string() });
			p.route('get', '/users/:id', { schema: { response: { 200: User, 204: null } } }, (req, reply) => {
				if (req.params.id === '1') return reply.json({ id: 1, name: 'Ana', passwordHash: 'x' });
				if (req.params.id === '2') return reply.json({ id: 2 });
				if (req.params.id === '3') return reply.status(201).json({ id: 3, name: 'Created' });
				if (req.params.id === '4') return reply.status(204).send('');
				reply.status(404).json({ message: 'No such user', code: 'not_found' });
			});
		});
		const one = await fetch(`${baseUrl}/users/1`);
		expect(await one.json()).toEqual({ id: 1, name: 'Ana' });

		const mismatch = await fetch(`${baseUrl}/users/2`);
		expect(mismatch.status).toBe(500);
		expect(await mismatch.json()).toMatchObject({ code: 'internal_error' });
		expect(lines.find(line => line.level === 'error')?.message).toBe('Response does not match its schema.response');

		const undeclared = await fetch(`${baseUrl}/users/3`);
		expect(undeclared.status).toBe(500);
		expect(lines.some(line => line.message.includes('201'))).toBe(true);

		expect((await fetch(`${baseUrl}/users/4`)).status).toBe(204);
		// Error statuses are not checked
		const missing = await fetch(`${baseUrl}/users/5`);
		expect(missing.status).toBe(404);
		expect(await missing.json()).toEqual({ message: 'No such user', code: 'not_found' });
	});

	it('refuses schemas that are not Standard Schemas at registration', () => {
		const p = Panel.make('bad');
		expect(() => p.route('post', '/x', { schema: { body: { type: 'object' } as never } }, () => {})).toThrow(
			/not a Standard Schema/,
		);
		expect(() => p.route('post', '/x', { rateLimit: { limit: 0, windowSeconds: 60 } }, () => {})).toThrow(/limit/);
	});

	it('rate-limits a route by IP and by user, with RateLimit headers and Retry-After', async () => {
		await start(p => {
			p.route('post', '/login', { rateLimit: { limit: 2, windowSeconds: 60 } }, (_req, reply) => reply.json({}));
			p.route(
				'get',
				'/report',
				// A function key: per tenant header
				{ rateLimit: [{ limit: 1, windowSeconds: 60, by: req => req.header('x-tenant') }] },
				(_req, reply) => reply.json({}),
			);
		});
		const first = await post(`${baseUrl}/login`, {});
		expect(first.headers.get('ratelimit-limit')).toBe('2');
		expect(first.headers.get('ratelimit-remaining')).toBe('1');
		await post(`${baseUrl}/login`, {});
		const third = await post(`${baseUrl}/login`, {});
		expect(third.status).toBe(429);
		expect(Number(third.headers.get('retry-after'))).toBeGreaterThan(0);
		expect((await third.json()).code).toBe('too_many_requests');

		expect((await fetch(`${baseUrl}/report`, { headers: { 'x-tenant': 'a' } })).status).toBe(200);
		expect((await fetch(`${baseUrl}/report`, { headers: { 'x-tenant': 'a' } })).status).toBe(429);
		expect((await fetch(`${baseUrl}/report`, { headers: { 'x-tenant': 'b' } })).status).toBe(200);
		// No key: not limited
		expect((await fetch(`${baseUrl}/report`)).status).toBe(200);
		expect((await fetch(`${baseUrl}/report`)).status).toBe(200);
	});

	it('keeps counting in this process when the rate-limit store fails, and logs it', async () => {
		const lines: Line[] = [];
		const broken: RateLimitStore = {
			increment: async () => {
				throw new Error('redis down');
			},
			get: async () => null,
			reset: async () => {},
		};
		await start(p => {
			p.logger(memoryLogger(lines)).http({ rateLimitStore: broken });
			p.use(rateLimit({ name: 'api', limit: 1, windowSeconds: 60 }), { scope: 'routes' });
			p.route('get', '/x', (_req, reply) => reply.json({}));
		});
		// Redis is down: the limit still applies (counted in memory) instead of every request passing
		expect((await fetch(`${baseUrl}/x`)).status).toBe(200);
		expect((await fetch(`${baseUrl}/x`)).status).toBe(429);
		expect(lines.filter(line => line.message.startsWith('Rate-limit store failed'))).toHaveLength(1);
	});

	it('describes the routes in an OpenAPI document served at /openapi.json', async () => {
		const Money = z.object({ amount: z.number().int(), currency: z.string().length(3) }).meta({ id: 'Money' });
		await start(p => {
			p.openapi({ info: { title: 'Shop API', version: '1.0.0' }, servers: [{ url: 'https://api.example.com' }] });
			p.route(
				'post',
				'/v1/orders/:id',
				{
					auth: 'required',
					rateLimit: { limit: 10, windowSeconds: 60 },
					schema: {
						params: z.object({ id: z.uuid() }),
						query: z.object({ dryRun: z.boolean().optional() }),
						body: z.object({ total: Money }),
						response: { 201: z.object({ id: z.string(), total: Money }), 204: null },
					},
					openapi: {
						operationId: 'createOrder',
						tags: ['orders'],
						summary: 'Create an order',
						errors: [409],
					},
				},
				(_req, reply) => reply.status(204).send(''),
			);
			p.route('get', '/v1/hidden', { schema: {}, openapi: { hidden: true } }, (_req, reply) => reply.json({}));
			p.route('get', '/not-listed', (_req, reply) => reply.json({}));
		});
		const res = await fetch(`${baseUrl}/openapi.json`);
		expect(res.status).toBe(200);
		const doc = await res.json();
		expect(doc.openapi).toBe('3.1.0');
		expect(doc.servers).toEqual([{ url: 'https://api.example.com' }]);
		expect(Object.keys(doc.paths)).toEqual(['/v1/orders/{id}']);

		const op = doc.paths['/v1/orders/{id}'].post;
		expect(op).toMatchObject({ operationId: 'createOrder', tags: ['orders'], summary: 'Create an order' });
		expect(op.security).toEqual([{ bearerAuth: [] }]);
		expect(op.parameters).toEqual([
			{
				name: 'id',
				in: 'path',
				required: true,
				schema: expect.objectContaining({ type: 'string', format: 'uuid' }),
			},
			{ name: 'dryRun', in: 'query', required: false, schema: { type: 'boolean' } },
		]);
		expect(op.requestBody.content['application/json'].schema).toEqual({
			$ref: '#/components/schemas/CreateOrderRequest',
		});
		expect(op.responses['201'].content['application/json'].schema).toEqual({
			$ref: '#/components/schemas/CreateOrderResponse201',
		});
		expect(op.responses['204']).toEqual({ description: 'No content' });
		expect(Object.keys(op.responses)).toEqual(['201', '204', '400', '401', '409', '429', 'default']);
		// Named nested schemas become shared components
		expect(doc.components.schemas.Money).toMatchObject({ type: 'object', required: ['amount', 'currency'] });
		expect(doc.components.schemas.CreateOrderRequest.properties.total).toEqual({
			$ref: '#/components/schemas/Money',
		});
		expect(doc.components.schemas.Error.required).toEqual(['message', 'code']);
		// No panel.auth() here: a generic bearer scheme (5.0: no JWT format any more)
		expect(doc.components.securitySchemes.bearerAuth).toEqual({ type: 'http', scheme: 'bearer' });

		// The same document from code, in OpenAPI 3.0 for older generators
		const v30 = panel!.openApiDocument({ info: { title: 'Shop API', version: '1.0.0' }, version: '3.0' });
		expect(v30.openapi).toBe('3.0.3');
		expect(JSON.stringify(v30)).not.toContain('$defs');
	});

	it("documents each route's guards: a session guard as its cookie, a token guard as a bearer token", async () => {
		const { MemoryAuthStore, memoryUsers } = await import('../src/http/testing');
		const { sessionGuard, tokenGuard } = await import('../src');
		const p = Panel.make('guards').auth({
			secret: 'a-test-secret-that-is-long-enough-0123456789',
			users: { default: memoryUsers([]) },
			guards: { admin: sessionGuard({ users: 'default' }), api: tokenGuard({ users: 'default' }) },
			store: new MemoryAuthStore(),
		});
		const documented = { openapi: { summary: 'x' } };
		p.route('get', '/session', { ...documented, auth: 'required' }, () => {});
		p.route('get', '/token', { ...documented, guard: 'api', abilities: ['orders:read'] }, () => {});
		p.route('get', '/either', { ...documented, guard: ['admin', 'api'], auth: 'optional' }, () => {});
		const doc = p.openApiDocument({ info: { title: 'x', version: '1' } });
		expect(doc.paths['/session'].get.security).toEqual([{ adminSession: [] }]);
		expect(doc.paths['/token'].get.security).toEqual([{ apiToken: [] }]);
		expect(doc.paths['/either'].get.security).toEqual([{}, { adminSession: [] }, { apiToken: [] }]);
		expect(doc.components.securitySchemes).toEqual({
			adminSession: { type: 'apiKey', in: 'cookie', name: 'kratos_admin_session' },
			apiToken: { type: 'http', scheme: 'bearer', bearerFormat: 'kjs personal access token' },
		});
	});

	it('refuses duplicate operation ids', () => {
		const p = Panel.make('dup');
		p.route('get', '/a', { openapi: { operationId: 'same' } }, () => {});
		p.route('get', '/b', { openapi: { operationId: 'same' } }, () => {});
		expect(() => p.openApiDocument({ info: { title: 'x', version: '1' } })).toThrow(/duplicate operationId same/);
	});
});

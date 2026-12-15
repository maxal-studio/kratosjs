import { afterEach, describe, expect, it } from 'vitest';
import { consoleLogger, ForbiddenError, HttpError, Panel, type KratosLogger, type ResponseInfo } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

type Line = { level: string; message: string; fields?: Record<string, unknown> };

function memoryLogger(lines: Line[]): KratosLogger {
	const write = (level: string) => (message: string, fields?: Record<string, unknown>) =>
		lines.push({ level, message, fields });
	return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('request lifecycle: ids, logger, panel.use(), onResponse, stop(), health', () => {
	let panel: Panel | undefined;
	let baseUrl = '';

	async function start(configure: (panel: Panel) => void): Promise<Panel> {
		const adapter = new InMemoryHttpAdapter();
		panel = Panel.make('lifecycle').httpAdapter(adapter).adminClient(false);
		configure(panel);
		await panel.start(0);
		baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
		return panel;
	}

	afterEach(async () => {
		await panel?.stop();
		panel = undefined;
		// Leave the console logger for the next test file
		Panel.make('reset').logger(consoleLogger);
	});

	it('gives every request an id, sends it back and adds it to error bodies', async () => {
		await start(p => {
			p.route('get', '/id', (req, reply) => reply.json({ id: req.id }));
			p.route('get', '/boom', () => {
				throw new HttpError(409, 'Taken', { code: 'taken' });
			});
		});
		const res = await fetch(`${baseUrl}/id`, { headers: { 'X-Request-Id': 'from-client' } });
		const { id } = await res.json();
		// Not trusted without trustProxy / requestIdHeader: a fresh UUID
		expect(id).toMatch(UUID);
		expect(res.headers.get('x-request-id')).toBe(id);

		const failed = await fetch(`${baseUrl}/boom`);
		const body = await failed.json();
		expect(body).toMatchObject({ code: 'taken', requestId: failed.headers.get('x-request-id') });

		const missing = await fetch(`${baseUrl}/nowhere`);
		expect(missing.headers.get('x-request-id')).toMatch(UUID);
	});

	it('reads a trusted incoming id, and only a well-formed one', async () => {
		await start(p => {
			p.http({ requestIdHeader: 'x-correlation-id' });
			p.route('get', '/id', (req, reply) => reply.json({ id: req.id }));
		});
		const trusted = await fetch(`${baseUrl}/id`, { headers: { 'X-Correlation-Id': 'lb-123.abc' } });
		expect((await trusted.json()).id).toBe('lb-123.abc');
		expect(trusted.headers.get('x-request-id')).toBe('lb-123.abc');

		const malformed = await fetch(`${baseUrl}/id`, { headers: { 'X-Correlation-Id': 'bad id\twith spaces' } });
		expect((await malformed.json()).id).toMatch(UUID);
	});

	it('with trustProxy, takes X-Request-Id only from a trusted proxy', async () => {
		const idFrom = async (trustProxy: any) => {
			await start(p => {
				p.http({ trustProxy });
				p.route('get', '/id', (req, reply) => reply.json({ id: req.id }));
			});
			const res = await fetch(`${baseUrl}/id`, { headers: { 'X-Request-Id': 'from-client' } });
			const { id } = await res.json();
			await panel?.stop();
			panel = undefined;
			return id;
		};
		expect(await idFrom('loopback')).toBe('from-client'); // the test client connects from loopback
		expect(await idFrom('10.0.0.0/8')).toMatch(UUID); // not a trusted proxy
		expect(await idFrom(false)).toMatch(UUID);
	});

	it('logs through panel.logger(): req.log carries the request id, unexpected errors are logged', async () => {
		const lines: Line[] = [];
		await start(p => {
			p.logger(memoryLogger(lines));
			p.route('get', '/note', (req, reply) => {
				req.log.info('hello', { extra: 1 });
				reply.json({ id: req.id });
			});
			p.route('get', '/crash', () => {
				throw new Error('db password is hunter2');
			});
		});
		const { id } = await (await fetch(`${baseUrl}/note`)).json();
		expect(lines).toContainEqual({ level: 'info', message: 'hello', fields: { requestId: id, extra: 1 } });

		const crash = await fetch(`${baseUrl}/crash`);
		expect(crash.status).toBe(500);
		expect(await crash.json()).toMatchObject({ message: 'Internal server error', code: 'internal_error' });
		const logged = lines.find(line => line.level === 'error');
		expect(logged?.message).toBe('Unhandled error');
		expect((logged?.fields?.error as Error).message).toBe('db password is hunter2');
		expect(logged?.fields).toMatchObject({ method: 'GET', path: '/crash' });
	});

	it("sends core's own warnings and errors to panel.logger(), not the console", async () => {
		const lines: Line[] = [];
		await start(p => {
			p.logger(memoryLogger(lines)).http({
				formatError: () => {
					throw new Error('formatter bug');
				},
			});
			p.route('get', '/denied', () => {
				throw new ForbiddenError('No');
			});
		});
		const res = await fetch(`${baseUrl}/denied`);
		expect(res.status).toBe(403);
		expect(await res.json()).toMatchObject({ message: 'No', code: 'forbidden' });
		const logged = lines.find(line => line.level === 'error');
		expect(logged?.message).toMatch(/formatError failed/);
		expect((logged?.fields?.error as Error).message).toBe('formatter bug');
	});

	it('writes an access log line per request when asked', async () => {
		const lines: Line[] = [];
		await start(p => {
			p.logger(memoryLogger(lines)).http({ accessLog: true });
			p.route('get', '/ok', (_req, reply) => reply.status(201).json({}));
		});
		const res = await fetch(`${baseUrl}/ok?token=secret`);
		const line = lines.find(entry => entry.message === 'request');
		expect(line?.fields).toMatchObject({
			method: 'GET',
			path: '/ok',
			status: 201,
			requestId: res.headers.get('x-request-id'),
		});
		expect(typeof line?.fields?.durationMs).toBe('number');
		expect(JSON.stringify(line)).not.toContain('secret');
	});

	it('runs panel.use() middleware in its scope', async () => {
		const seen: string[] = [];
		await start(p => {
			p.use(async (req, _reply, next) => {
				seen.push(`all:${req.path}`);
				await next();
			});
			p.use(
				async (req, _reply, next) => {
					seen.push(`routes:${req.path}`);
					await next();
				},
				{ scope: 'routes' },
			);
			p.use(
				async (req, _reply, next) => {
					seen.push(`panel:${req.path}`);
					await next();
				},
				{ scope: 'panel' },
			);
			p.use(
				async (req, reply, next) => {
					if (req.query.blocked) return reply.status(503).json({ code: 'maintenance' });
					await next();
				},
				{ scope: 'routes' },
			);
			p.route('get', '/page', (_req, reply) => reply.json({ ok: true }));
		});
		await fetch(`${baseUrl}/page`);
		await fetch(`${baseUrl}/kratosjs/api/meta`);
		expect(seen).toEqual(['all:/page', 'routes:/page', 'all:/kratosjs/api/meta', 'panel:/kratosjs/api/meta']);
		expect((await fetch(`${baseUrl}/page?blocked=1`)).status).toBe(503);
		expect(() => p_use_invalid()).toThrow(/scope/);

		function p_use_invalid() {
			Panel.make('x').use(async () => {}, { scope: 'everything' as never });
		}
	});

	it('runs onResponse hooks with the status, duration and answered error', async () => {
		const calls: { path: string; info: ResponseInfo; header?: string }[] = [];
		await start(p => {
			p.onResponse((req, reply, info) => {
				calls.push({ path: req.path, info, header: reply.getHeader('x-request-id') });
			});
			p.onResponse(() => {
				throw new Error('hook bug');
			});
			p.route('get', '/ok', (_req, reply) => reply.json({}));
			p.route('get', '/gone', () => {
				throw new HttpError(410, 'Gone');
			});
		});
		const ok = await fetch(`${baseUrl}/ok`);
		expect(ok.status).toBe(200); // a failing hook changes nothing
		await fetch(`${baseUrl}/gone`);
		await fetch(`${baseUrl}/kratosjs/api/nothing-here`);
		expect(calls.map(call => [call.path, call.info.statusCode])).toEqual([
			['/ok', 200],
			['/gone', 410],
			['/kratosjs/api/nothing-here', 404],
		]);
		expect(calls[0].info.error).toBeUndefined();
		expect((calls[1].info.error as Error).message).toBe('Gone');
		expect(calls[0].header).toBe(ok.headers.get('x-request-id'));
		expect(typeof calls[0].info.durationMs).toBe('number');
	});

	it('stop() lets running requests finish and answers 503 to new ones', async () => {
		let release!: () => void;
		const gate = new Promise<void>(resolve => (release = resolve));
		let entered!: () => void;
		const running = new Promise<void>(resolve => (entered = resolve));
		const p = await start(app => {
			app.route('get', '/slow', async (_req, reply) => {
				entered();
				await gate;
				reply.json({ done: true });
			});
			app.route('get', '/fast', (_req, reply) => reply.json({}));
		});
		const slow = fetch(`${baseUrl}/slow`);
		await running;
		expect(p.getInFlightRequests()).toBe(1);

		const stopping = p.stop({ timeoutMs: 5000 });
		const refused = await fetch(`${baseUrl}/fast`);
		expect(refused.status).toBe(503);
		expect(refused.headers.get('retry-after')).toBe('5');
		expect((await refused.json()).code).toBe('service_unavailable');

		release();
		const finished = await slow;
		expect(await finished.json()).toEqual({ done: true });
		await stopping;
		expect(p.getInFlightRequests()).toBe(0);
		panel = undefined;
	});

	it('serves /healthz and /readyz; failing checks give 503 without their messages', async () => {
		let redisUp = true;
		const lines: Line[] = [];
		await start(p => {
			p.logger(memoryLogger(lines)).health({
				checks: {
					redis: () => {
						if (!redisUp) throw new Error('ECONNREFUSED 10.0.0.5:6379');
					},
					slow: () => new Promise(resolve => setTimeout(resolve, 5)),
				},
				timeoutMs: 1000,
			});
		});
		const live = await fetch(`${baseUrl}/healthz`);
		expect(live.status).toBe(200);
		expect(await live.json()).toEqual({ status: 'ok' });
		expect(live.headers.get('cache-control')).toBe('no-store');

		const ready = await fetch(`${baseUrl}/readyz`);
		expect(ready.status).toBe(200);
		expect(await ready.json()).toEqual({ status: 'ok', checks: { redis: 'ok', slow: 'ok' } });

		redisUp = false;
		const down = await fetch(`${baseUrl}/readyz`);
		expect(down.status).toBe(503);
		const text = await down.text();
		expect(JSON.parse(text)).toEqual({ status: 'error', checks: { redis: 'error', slow: 'ok' } });
		expect(text).not.toContain('ECONNREFUSED');
		expect(lines.some(line => line.message === 'Readiness check "redis" failed')).toBe(true);
	});
});

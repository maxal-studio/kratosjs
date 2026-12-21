import { describe, expect, it } from 'vitest';
import type { Panel } from '../src';
import { buildKratosRequest } from '../src/http/request';
import { createReply } from '../src/http/reply';
import type { ReplyDriver } from '../src/http/types';
import { ViewService } from '../src/views/ViewService';
import type { ResolvedViewsConfig, ViewShareFn } from '../src/views/types';
import {
	lazyProp,
	VIEW_HEADER,
	VIEW_ONLY_HEADER,
	VIEW_COMPONENT_HEADER,
	VIEW_VERSION_HEADER,
} from '../src/views/protocol';
import { encodeFlash } from '../src/views/flash';

/**
 * Unit tests for the view protocol (ViewService.handleView), JSON path.
 * The HTML/SSR path is covered by the example-app e2e (it needs a Vite build).
 */

function makeReply() {
	let status = 200;
	const headers: Record<string, string> = {};
	const setCookies: string[] = [];
	let body: string | Buffer | undefined;
	const driver: ReplyDriver = {
		raw: {},
		setStatus: c => {
			status = c;
		},
		setHeader: (n, v) => {
			headers[n.toLowerCase()] = v;
		},
		appendHeader: (_n, v) => {
			setCookies.push(v);
		},
		sendBody: b => {
			body = b;
		},
	};
	return {
		reply: createReply(driver),
		result: () => ({ status, headers, setCookies, body: body as string | undefined }),
	};
}

function makeRequest(opts: {
	method?: string;
	url?: string;
	headers?: Record<string, string>;
	cookies?: Record<string, string>;
}) {
	const headers: Record<string, string> = { ...(opts.headers ?? {}) };
	if (opts.cookies) {
		headers['cookie'] = Object.entries(opts.cookies)
			.map(([k, v]) => `${k}=${v}`)
			.join('; ');
	}
	return buildKratosRequest({
		method: opts.method ?? 'GET',
		url: opts.url ?? '/',
		protocol: 'http',
		headers,
		raw: {},
		panel: panelStub,
	});
}

const shareFns: ViewShareFn[] = [];
const panelStub = {
	resolveLocale: () => 'en',
	getCsrfSecret: () => 'csrf-secret',
	getViewShareFns: () => shareFns,
	getPublicMetadata: () => undefined,
	resolvePublicMetadata: async () => ({}),
} as unknown as Panel;

function makeService(overrides: Partial<ResolvedViewsConfig> = {}): ViewService {
	const config: ResolvedViewsConfig = {
		template: 'views.html',
		assetsBase: '/views/',
		loginPath: '/login',
		csrf: true,
		...overrides,
	};
	return new ViewService(panelStub, config, { mode: 'development' });
}

describe('ViewService view protocol (JSON path)', () => {
	it('returns the page object as JSON on a client-router request', async () => {
		const service = makeService();
		const req = makeRequest({ headers: { [VIEW_HEADER]: 'true' }, url: '/blog?page=1' });
		const { reply, result } = makeReply();

		await service.handleView(req, reply, 'blog/Index', { title: 'Blog' });

		const { status, headers, body } = result();
		expect(status).toBe(200);
		expect(headers['x-kratos-view']).toBe('true');
		// The page carries the CSRF token (csrf on by default): per-cookie, never stored (#20)
		expect(headers['vary']).toBe('X-Kratos-View, Cookie');
		const page = JSON.parse(body!);
		expect(page.component).toBe('blog/Index');
		expect(page.url).toBe('/blog?page=1');
		expect(page.props.title).toBe('Blog');
		expect(page.props.auth).toEqual({ user: null });
		expect(page.props.locale).toBe('en');
		expect(page.props.csrf).toBeNull();
	});

	it('filters props to `only` on a partial reload for the same component', async () => {
		const service = makeService();
		const req = makeRequest({
			headers: {
				[VIEW_HEADER]: 'true',
				[VIEW_ONLY_HEADER]: 'a',
				[VIEW_COMPONENT_HEADER]: 'blog/Index',
			},
		});
		const { reply, result } = makeReply();

		await service.handleView(req, reply, 'blog/Index', { a: 1, b: 2 });

		const page = JSON.parse(result().body!);
		expect(page.props.a).toBe(1);
		expect(page.props.b).toBeUndefined();
	});

	it('excludes lazy props unless named in `only`', async () => {
		const service = makeService();

		// Full (non-partial) view request → lazy prop skipped, its factory never runs.
		let ran = false;
		const req1 = makeRequest({ headers: { [VIEW_HEADER]: 'true' } });
		const r1 = makeReply();
		await service.handleView(req1, r1.reply, 'Page', {
			heavy: lazyProp(() => {
				ran = true;
				return 'H';
			}),
		});
		expect(JSON.parse(r1.result().body!).props.heavy).toBeUndefined();
		expect(ran).toBe(false);

		// Partial naming the lazy prop → included and evaluated.
		const req2 = makeRequest({
			headers: { [VIEW_HEADER]: 'true', [VIEW_ONLY_HEADER]: 'heavy', [VIEW_COMPONENT_HEADER]: 'Page' },
		});
		const r2 = makeReply();
		await service.handleView(req2, r2.reply, 'Page', { heavy: lazyProp(() => 'H') });
		expect(JSON.parse(r2.result().body!).props.heavy).toBe('H');
	});

	it('409s with X-Kratos-Location when the asset version drifted', async () => {
		const service = makeService({ version: 'server-v2' });
		const req = makeRequest({
			method: 'GET',
			url: '/blog',
			headers: { [VIEW_HEADER]: 'true', [VIEW_VERSION_HEADER]: 'client-v1' },
		});
		const { reply, result } = makeReply();

		await service.handleView(req, reply, 'blog/Index', {});

		const { status, headers, body } = result();
		expect(status).toBe(409);
		expect(headers['x-kratos-location']).toBe('/blog');
		expect(JSON.parse(body!)).toEqual({ location: '/blog' });
	});

	it('merges viewShare() props and awaits function/promise props', async () => {
		shareFns.push(() => ({ tenant: 'acme' }));
		try {
			const service = makeService();
			const req = makeRequest({ headers: { [VIEW_HEADER]: 'true' } });
			const { reply, result } = makeReply();

			await service.handleView(req, reply, 'Page', {
				posts: async () => [{ id: 1 }],
				count: () => 5,
			});

			const page = JSON.parse(result().body!);
			expect(page.props.tenant).toBe('acme');
			expect(page.props.posts).toEqual([{ id: 1 }]);
			expect(page.props.count).toBe(5);
		} finally {
			shareFns.pop();
		}
	});

	it('resolves viewShare() functions and page props concurrently (later share wins)', async () => {
		const events: string[] = [];
		const step = (name: string, value: Record<string, unknown> | number) => async () => {
			events.push(`${name}:start`);
			await new Promise(resolve => setTimeout(resolve, 10));
			events.push(`${name}:end`);
			return value;
		};
		shareFns.push(step('share1', { who: 'first', a: 1 }) as unknown as ViewShareFn);
		shareFns.push(step('share2', { who: 'second' }) as unknown as ViewShareFn);
		try {
			const service = makeService();
			const req = makeRequest({ headers: { [VIEW_HEADER]: 'true' } });
			const { reply, result } = makeReply();

			await service.handleView(req, reply, 'Page', { p1: step('prop1', 1), p2: step('prop2', 2) });

			const starts = events.filter(e => e.endsWith(':start'));
			expect(starts).toHaveLength(4);
			// Every function started before the first one finished
			expect(events.slice(0, 4)).toEqual(starts);
			const props = JSON.parse(result().body!).props;
			expect(props).toMatchObject({ who: 'second', a: 1, p1: 1, p2: 2 });
		} finally {
			shareFns.splice(0);
		}
	});

	it('includes site publicMetadata as a shared prop when configured', async () => {
		const pmPanel = {
			resolveLocale: () => 'en',
			getCsrfSecret: () => 'csrf-secret',
			getViewShareFns: () => [],
			getPublicMetadata: () => ({ title: 'Acme' }),
			resolvePublicMetadata: async () => ({ title: 'Acme', keywords: 'a,b' }),
		} as unknown as Panel;
		const service = new ViewService(
			pmPanel,
			{ template: 'views.html', assetsBase: '/views/', loginPath: '/login', csrf: true },
			{ mode: 'development' },
		);
		const req = makeRequest({ headers: { [VIEW_HEADER]: 'true' } });
		const { reply, result } = makeReply();

		await service.handleView(req, reply, 'Page', {});

		expect(JSON.parse(result().body!).props.publicMetadata).toEqual({ title: 'Acme', keywords: 'a,b' });
	});

	it('reads and clears flash errors into props.errors', async () => {
		const service = makeService();
		const req = makeRequest({
			headers: { [VIEW_HEADER]: 'true' },
			cookies: { kratosjs_view_flash: encodeFlash({ errors: { name: 'Required' } }) },
		});
		const { reply, result } = makeReply();

		await service.handleView(req, reply, 'Page', {});

		const { setCookies, body } = result();
		expect(JSON.parse(body!).props.errors).toEqual({ name: 'Required' });
		// The flash cookie is cleared (an expiring Set-Cookie is emitted).
		expect(setCookies.some(c => c.startsWith('kratosjs_view_flash='))).toBe(true);
	});
});

describe('reply.back() target', () => {
	const at = (referer?: string) =>
		buildKratosRequest({
			method: 'POST',
			url: '/contact',
			protocol: 'https',
			host: 'site.example',
			headers: referer ? { referer } : {},
			panel: {} as Panel,
		});

	it('follows a Referer on this site, keeping path and query', async () => {
		const { backTarget } = await import('../src/views/pipeline');
		expect(backTarget(at('https://site.example/contact?step=2'))).toBe('/contact?step=2');
		expect(backTarget(at('/pricing'))).toBe('/pricing');
	});

	it('never follows a Referer on another origin', async () => {
		const { backTarget } = await import('../src/views/pipeline');
		expect(backTarget(at('https://evil.example/phish'))).toBe('/');
		expect(backTarget(at('//evil.example/phish'))).toBe('/');
		expect(backTarget(at('http://site.example/contact'))).toBe('/');
		expect(backTarget(at('javascript:alert(1)'), '/home')).toBe('/home');
		// a same-origin Referer whose path normalises to //evil.example
		expect(backTarget(at('https://site.example/.//evil.example'))).toBe('/');
		expect(backTarget(at())).toBe('/');
	});
});

describe('view CSRF tokens', () => {
	it('signs tokens and refuses a planted (unsigned) pair', async () => {
		const { mintCsrfToken, verifyCsrfToken, isCsrfTokenSigned } = await import('../src/views/csrf');
		const secret = 'csrf-secret';
		const token = mintCsrfToken(secret);
		expect(isCsrfTokenSigned(token, secret)).toBe(true);
		expect(verifyCsrfToken(token, token, secret)).toBe(true);

		// An attacker on a sibling subdomain sets the cookie and the header to a value of its choice
		const planted = 'a'.repeat(64);
		expect(verifyCsrfToken(planted, planted, secret)).toBe(false);
		expect(verifyCsrfToken(`${planted}.forged`, `${planted}.forged`, secret)).toBe(false);
		expect(verifyCsrfToken(token, mintCsrfToken(secret), secret)).toBe(false);
	});

	it('csrfProtection accepts the header or a _csrf body field', async () => {
		const { csrfProtection } = await import('../src/views/middleware');
		const { mintCsrfToken } = await import('../src/views/csrf');
		const secret = 'csrf-secret';
		const panel = { getCsrfSecret: () => secret } as unknown as Panel;
		const token = mintCsrfToken(secret);
		const run = async (headers: Record<string, string>, body?: unknown) => {
			const req = buildKratosRequest({
				method: 'POST',
				url: '/contact',
				protocol: 'http',
				headers: { cookie: `kratosjs_csrf=${token}`, ...headers },
				body,
				panel,
			});
			const { reply, result } = makeReply();
			let passed = false;
			await csrfProtection(panel)(req, reply, async () => {
				passed = true;
			});
			return passed ? 200 : result().status;
		};
		expect(await run({ 'x-kratos-csrf': token })).toBe(200);
		expect(await run({}, { _csrf: token })).toBe(200);
		expect(await run({})).toBe(419);
		expect(await run({ 'x-kratos-csrf': 'nope' })).toBe(419);
	});

	it('in production reads only the __Host- cookie, which a sibling subdomain cannot set', async () => {
		const { csrfProtection } = await import('../src/views/middleware');
		const { mintCsrfToken } = await import('../src/views/csrf');
		const secret = 'csrf-secret';
		const panel = { getCsrfSecret: () => secret } as unknown as Panel;
		// A valid signed token the attacker fetched from the site, planted from a subdomain
		const token = mintCsrfToken(secret);
		const run = async (cookie: string) => {
			const req = buildKratosRequest({
				method: 'POST',
				url: '/contact',
				protocol: 'https',
				headers: { cookie, 'x-kratos-csrf': token },
				panel,
			});
			const { reply, result } = makeReply();
			let passed = false;
			await csrfProtection(panel)(req, reply, async () => {
				passed = true;
			});
			return passed ? 200 : result().status;
		};
		const env = process.env.NODE_ENV;
		process.env.NODE_ENV = 'production';
		try {
			expect(await run(`kratosjs_csrf=${token}`)).toBe(419);
			expect(await run(`__Host-kratosjs_csrf=${token}`)).toBe(200);
		} finally {
			process.env.NODE_ENV = env;
		}
	});
});

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ForbiddenError, NotFoundError, TooManyRequestsError, adminRoute } from '../src';
import type { InMemoryHttpAdapter } from '../src/http/testing';
import { ValidationError } from '../src/resource/types';
import { asBrowser, asView, startViewPanel } from './viewTestPanel';

// Errors thrown by view routes answer a page to a browser, with the error's status.

const asApi = { Accept: 'application/json' };

describe('view route errors with panel.notFound() and panel.errorView(component)', () => {
	let adapter: InMemoryHttpAdapter;
	let baseUrl: string;

	beforeAll(async () => {
		({ adapter, baseUrl } = await startViewPanel(panel => {
			panel.notFound((req, reply) => reply.view('errors/NotFound', { message: `Nothing at ${req.path}` }));
			panel.errorView('errors/Error');
			panel.route('get', '/posts/:slug', () => {
				throw new NotFoundError('No such post');
			});
			panel.route('get', '/admin-only', () => {
				throw new ForbiddenError('Staff only', { code: 'staff_only' });
			});
			panel.route('get', '/boom', () => {
				throw new Error('password=hunter2 at db.ts:12');
			});
			panel.route('get', '/slow-down', () => {
				throw new TooManyRequestsError('Slow down', { retryAfter: 30 });
			});
			panel.route(
				'get',
				'/guarded',
				() => {
					throw new ForbiddenError('Middleware said no');
				},
				(_req, reply) => reply.view('Never'),
			);
			panel.route('post', '/contact', () => {
				throw new ValidationError('Email is required', 'email');
			});
			panel.route('get', '/api-route', adminRoute(panel, { auth: 'optional' }), () => {
				throw new ForbiddenError('API says no');
			});
		}));
	});

	afterAll(async () => {
		await adapter.close();
	});

	it('renders panel.notFound() for a thrown 404 (browser and client router)', async () => {
		const html = await fetch(`${baseUrl}/posts/missing`, { headers: asBrowser });
		expect(html.status).toBe(404);
		expect(html.headers.get('content-type')).toContain('text/html');
		expect(await html.text()).toContain('data-component="errors/NotFound"');

		const json = await fetch(`${baseUrl}/posts/missing`, { headers: asView });
		expect(json.status).toBe(404);
		expect((await json.json()).component).toBe('errors/NotFound');
	});

	it('renders the error view with the status, message and code', async () => {
		const res = await fetch(`${baseUrl}/admin-only`, { headers: asView });
		expect(res.status).toBe(403);
		const page = await res.json();
		expect(page.component).toBe('errors/Error');
		expect(page.props).toMatchObject({ status: 403, message: 'Staff only', code: 'staff_only' });
	});

	it('never shows the message of an unexpected error', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const res = await fetch(`${baseUrl}/boom`, { headers: asBrowser });
			expect(res.status).toBe(500);
			const body = await res.text();
			expect(body).toContain('data-component="errors/Error"');
			expect(body).toContain('Internal server error');
			expect(body).not.toContain('hunter2');
			expect(error).toHaveBeenCalled();
		} finally {
			error.mockRestore();
		}
	});

	it("keeps the error's headers", async () => {
		const res = await fetch(`${baseUrl}/slow-down`, { headers: asBrowser });
		expect(res.status).toBe(429);
		expect(res.headers.get('retry-after')).toBe('30');
	});

	it('handles errors thrown by route middleware too', async () => {
		const res = await fetch(`${baseUrl}/guarded`, { headers: asBrowser });
		expect(res.status).toBe(403);
		expect(await res.text()).toContain('data-component="errors/Error"');
	});

	it('keeps JSON for API clients, admin routes and the 422 error bag', async () => {
		const api = await fetch(`${baseUrl}/admin-only`, { headers: asApi });
		expect(api.status).toBe(403);
		expect(await api.json()).toMatchObject({ message: 'Staff only', code: 'staff_only' });

		const admin = await fetch(`${baseUrl}/kratosjs/api/api-route`, { headers: asBrowser });
		expect(admin.status).toBe(403);
		expect(await admin.json()).toMatchObject({ message: 'API says no', code: 'forbidden' });

		const bag = await fetch(`${baseUrl}/contact`, { method: 'POST', headers: asView });
		expect(bag.status).toBe(422);
		expect(await bag.json()).toEqual({ errors: { email: 'Email is required' }, message: 'Email is required' });
	});
});

describe('view route errors without an error view', () => {
	let adapter: InMemoryHttpAdapter;
	let baseUrl: string;

	beforeAll(async () => {
		({ adapter, baseUrl } = await startViewPanel(panel => {
			panel.route('get', '/missing', () => {
				throw new NotFoundError('No such <page>');
			});
			panel.route('get', '/boom', () => {
				throw new Error('secret detail');
			});
		}));
	});

	afterAll(async () => {
		await adapter.close();
	});

	it('answers a browser a plain HTML page with the status (escaped message)', async () => {
		const res = await fetch(`${baseUrl}/missing`, { headers: asBrowser });
		expect(res.status).toBe(404);
		expect(res.headers.get('content-type')).toContain('text/html');
		const body = await res.text();
		expect(body).toContain('404 Not Found');
		expect(body).toContain('No such &#60;page&#62;');
	});

	it('hides unexpected messages on the plain page', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const res = await fetch(`${baseUrl}/boom`, { headers: asBrowser });
			expect(res.status).toBe(500);
			const body = await res.text();
			expect(body).toContain('Internal server error');
			expect(body).not.toContain('secret detail');
		} finally {
			error.mockRestore();
		}
	});

	it('answers the client router the JSON error (it then loads the page)', async () => {
		const res = await fetch(`${baseUrl}/missing`, { headers: asView });
		expect(res.status).toBe(404);
		expect(res.headers.get('x-kratos-view')).toBeNull();
		expect(await res.json()).toMatchObject({ message: 'No such <page>', code: 'not_found' });
	});
});

describe('panel.errorView(handler) and failures inside error pages', () => {
	let adapter: InMemoryHttpAdapter;
	let baseUrl: string;
	const seen: unknown[] = [];

	beforeAll(async () => {
		({ adapter, baseUrl } = await startViewPanel(panel => {
			panel.notFound(() => {
				throw new NotFoundError('The 404 page itself 404s');
			});
			panel.errorView((_req, reply, info) => {
				seen.push(info.error);
				if (info.status === 418) throw new Error('error page broke');
				return reply.view('errors/Custom', { message: `${info.status}: ${info.message}` });
			});
			panel.route('get', '/missing', () => {
				throw new NotFoundError('gone');
			});
			panel.route('get', '/forbidden', () => {
				throw new ForbiddenError('x', {}) as never;
			});
			panel.route('get', '/broken', () => {
				const e = new ForbiddenError('teapot');
				(e as { status: number }).status = 418;
				throw e;
			});
		}));
	});

	afterAll(async () => {
		await adapter.close();
	});

	it('passes the error info (thrown value included) to the handler', async () => {
		const res = await fetch(`${baseUrl}/forbidden`, { headers: asView });
		expect(res.status).toBe(403);
		expect((await res.json()).props.message).toBe('403: x');
		expect(seen.at(-1)).toBeInstanceOf(ForbiddenError);
	});

	it('does not loop when the notFound handler throws a 404', async () => {
		const res = await fetch(`${baseUrl}/missing`, { headers: asBrowser });
		expect(res.status).toBe(404);
		expect(await res.text()).toContain('404: The 404 page itself 404s');
	});

	it('falls back to the plain page when the error view throws', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const res = await fetch(`${baseUrl}/broken`, { headers: asBrowser });
			expect(res.status).toBe(418);
			expect(await res.text()).toContain('<h1>418');
		} finally {
			error.mockRestore();
		}
	});
});

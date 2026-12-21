import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Router } from './router';
import type { PageResolver } from './pageResolver';
import type { ViewPage } from './protocol';

/**
 * G1b carry-over: a views write answered 419 (the session's CSRF token rotated, e.g. after
 * `POST /auth/confirm` or a sign-in in another tab) fetches the page's current `csrfToken`
 * once with a partial reload and sends the write again, instead of a hard navigation.
 */
const Component = () => null;
const resolver: PageResolver = { resolve: async () => Component } as unknown as PageResolver;

function viewResponse(body: ViewPage) {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { 'Content-Type': 'application/json', 'X-Kratos-View': 'true' },
	});
}

describe('views router: 419 retry', () => {
	let router: Router;

	beforeEach(() => {
		window.history.replaceState(null, '', '/account');
		router = new Router();
		window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
	});

	afterEach(() => {
		router.dispose();
		vi.restoreAllMocks();
	});

	it('refreshes the csrfToken prop once and retries the write', async () => {
		router.init(resolver, {
			Component,
			page: { component: 'Account', props: { csrfToken: 'old' }, url: '/account', version: 'v1' },
		});
		const sent: Array<{ method: string; csrf: string | null; only: string | null }> = [];
		vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
			const headers = new Headers(init?.headers);
			const method = init?.method ?? 'GET';
			sent.push({ method, csrf: headers.get('X-Kratos-CSRF'), only: headers.get('X-Kratos-View-Only') });
			if (method === 'GET') {
				return viewResponse({
					component: 'Account',
					props: { csrfToken: 'new' },
					url: '/account',
					version: 'v1',
				});
			}
			if (headers.get('X-Kratos-CSRF') !== 'new') {
				return new Response(JSON.stringify({ code: 'csrf_mismatch' }), { status: 419 });
			}
			return viewResponse({
				component: 'Account',
				props: { csrfToken: 'new', saved: true },
				url: '/account',
				version: 'v1',
			});
		});
		await router.post('/account', { name: 'x' });
		expect(sent.map(s => `${s.method}:${s.csrf}`)).toEqual(['POST:old', 'GET:null', 'POST:new']);
		expect(router.getState()?.page.props.saved).toBe(true);
	});
});

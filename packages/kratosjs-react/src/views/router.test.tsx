import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Router } from './router';
import type { PageResolver } from './pageResolver';
import type { ViewPage } from './protocol';

// KJS-18: the views router must keep the visitor's address (and its #hash).

const Component = () => null;
const resolver: PageResolver = { resolve: async () => Component } as unknown as PageResolver;

function page(url: string, component = 'Home'): ViewPage {
	return { component, props: {}, url, version: 'v1' };
}

function viewResponse(body: ViewPage) {
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: { 'Content-Type': 'application/json', 'X-Kratos-View': 'true' },
	});
}

describe('views router address handling', () => {
	let router: Router;

	beforeEach(() => {
		window.history.replaceState(null, '', '/');
		router = new Router();
		window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
	});

	afterEach(() => {
		router.dispose();
		vi.restoreAllMocks();
	});

	it('keeps the #hash of a deep link on load', () => {
		window.history.replaceState(null, '', '/?ref=x#pricing');
		router.init(resolver, { Component, page: page('/?ref=x') });
		expect(window.location.pathname + window.location.search + window.location.hash).toBe('/?ref=x#pricing');
	});

	it('does not replace the address with an internal page.url on load', () => {
		window.history.replaceState(null, '', '/missing-page');
		router.init(resolver, { Component, page: page('/__internal/not-found', 'NotFound') });
		expect(window.location.pathname).toBe('/missing-page');
	});

	it('keeps the #hash of the URL it navigates to', async () => {
		router.init(resolver, { Component, page: page('/') });
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(viewResponse(page('/docs')));
		await router.visit('/docs#install');
		expect(fetchMock.mock.calls[0][0]).toBe('/docs');
		expect(window.location.pathname + window.location.hash).toBe('/docs#install');
	});

	it('drops the #hash when the server answered for another URL (redirect)', async () => {
		router.init(resolver, { Component, page: page('/') });
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(viewResponse(page('/login')));
		await router.visit('/account#billing');
		expect(window.location.pathname + window.location.hash).toBe('/login');
	});

	it('does not refetch when only the #hash changes (in-page anchor)', async () => {
		router.init(resolver, { Component, page: page('/') });
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(viewResponse(page('/')));
		window.history.pushState(null, '', '/#faq');
		window.dispatchEvent(new PopStateEvent('popstate'));
		await Promise.resolve();
		expect(fetchMock).not.toHaveBeenCalled();
	});
	it('never sends cookies or the CSRF token to another origin', async () => {
		router.init(resolver, { Component, page: { ...page('/'), props: { csrfToken: 'secret-token' } } });
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(viewResponse(page('/')));
		await expect(router.post('https://evil.example/collect', { a: 1 })).rejects.toThrow(/cross-origin/);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("sends the page's csrfToken prop as the header on a write, not a cookie", async () => {
		router.init(resolver, { Component, page: { ...page('/'), props: { csrfToken: 'session-token' } } });
		// 5.0 has no readable CSRF cookie: a cookie of the 4.x name must be ignored
		vi.spyOn(document, 'cookie', 'get').mockReturnValue('kratosjs_csrf=planted; __Host-kratosjs_csrf=planted');
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(viewResponse(page('/')));
		await router.post('/contact', { a: 1 });
		const headers = fetchMock.mock.calls[0][1]?.headers as Record<string, string>;
		expect(headers['X-Kratos-CSRF']).toBe('session-token');
	});

	it('sends the token of the page on screen (it rotates when the session does)', async () => {
		router.init(resolver, { Component, page: { ...page('/login'), props: { csrfToken: 'pre-session' } } });
		const fetchMock = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(viewResponse({ ...page('/account'), props: { csrfToken: 'signed-in' } }))
			.mockResolvedValueOnce(viewResponse(page('/account')));
		await router.post('/login', { email: 'a@b.c' });
		await router.post('/account', { name: 'A' });
		expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>)['X-Kratos-CSRF']).toBe('pre-session');
		expect((fetchMock.mock.calls[1][1]?.headers as Record<string, string>)['X-Kratos-CSRF']).toBe('signed-in');
	});

	it('sends no CSRF header on a GET, nor when the page has no token', async () => {
		router.init(resolver, { Component, page: { ...page('/'), props: { csrfToken: 'session-token' } } });
		// The answer to the GET is a page without a token (views({ csrf: false }))
		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => viewResponse(page('/docs')));
		await router.visit('/docs');
		expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>)['X-Kratos-CSRF']).toBeUndefined();
		await router.post('/contact', {});
		expect((fetchMock.mock.calls[1][1]?.headers as Record<string, string>)['X-Kratos-CSRF']).toBeUndefined();
	});

	it('updates <html lang> and dir when the server sends them (KJS-30)', async () => {
		router.init(resolver, { Component, page: page('/') });
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(viewResponse({ ...page('/ar'), lang: 'ar', dir: 'rtl' }));
		await router.visit('/ar');
		expect(document.documentElement.lang).toBe('ar');
		expect(document.documentElement.dir).toBe('rtl');
		document.documentElement.lang = '';
		document.documentElement.dir = '';
	});

	it('survives a malformed #hash', async () => {
		router.init(resolver, { Component, page: page('/') });
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(viewResponse(page('/docs')));
		await expect(router.visit('/docs#%E0%A4%A')).resolves.toBeUndefined();
	});
});

describe('views router and error statuses', () => {
	let router: Router;

	beforeEach(() => {
		window.history.replaceState(null, '', '/');
		router = new Router();
		window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
	});

	afterEach(() => {
		router.dispose();
		vi.restoreAllMocks();
	});

	function viewResponseWithStatus(body: ViewPage, status: number) {
		return new Response(JSON.stringify(body), {
			status,
			headers: { 'Content-Type': 'application/json', 'X-Kratos-View': 'true' },
		});
	}

	it('renders a page answered with an error status (404, 409, 422, 500)', async () => {
		router.init(resolver, { Component, page: page('/') });
		for (const [status, component] of [
			[404, 'errors/NotFound'],
			[409, 'errors/Conflict'],
			[422, 'Form'],
			[500, 'errors/Error'],
		] as const) {
			const onError = vi.fn();
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(
				viewResponseWithStatus(page(`/p${status}`, component), status),
			);
			await router.visit(`/p${status}`, { onError });
			expect(router.getState()?.page.component).toBe(component);
			expect(window.location.pathname).toBe(`/p${status}`);
			expect(onError).not.toHaveBeenCalled();
		}
	});

	it('keeps the #hash when a 409 sends it to the same page as a document, not to another one', async () => {
		router.init(resolver, { Component, page: page('/') });
		const conflict = (location: string) =>
			new Response('{}', { status: 409, headers: { 'X-Kratos-Location': location } });
		const location = { origin: 'http://localhost', pathname: '/', search: '', hash: '', href: 'http://localhost/' };
		vi.stubGlobal('location', location);
		try {
			vi.spyOn(globalThis, 'fetch').mockImplementation(async () => conflict('/terms'));
			await router.visit('/terms#privacy');
			expect(location.href).toBe('/terms#privacy');
			vi.spyOn(globalThis, 'fetch').mockImplementation(async () => conflict('/login?redirect=%2Fterms'));
			await router.visit('/terms#privacy');
			expect(location.href).toBe('/login?redirect=%2Fterms');
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('reloads for a 409 with a #hash on the page already shown (assigning it would only scroll)', async () => {
		router.init(resolver, { Component, page: page('/') });
		const location = { ...{ origin: 'http://localhost', pathname: '/contact', search: '' }, reload: vi.fn() };
		const stub = { ...location, hash: '', href: 'http://localhost/contact' };
		const replaceState = vi.spyOn(window.history, 'replaceState').mockImplementation(() => {});
		vi.stubGlobal('location', stub);
		try {
			vi.spyOn(globalThis, 'fetch').mockResolvedValue(
				new Response('{}', { status: 409, headers: { 'X-Kratos-Location': '/contact' } }),
			);
			await router.visit('/contact#form');
			expect(replaceState).toHaveBeenCalledWith(expect.anything(), '', 'http://localhost/contact#form');
			expect(stub.reload).toHaveBeenCalledTimes(1);
			expect(stub.href).toBe('http://localhost/contact');
		} finally {
			vi.unstubAllGlobals();
			replaceState.mockRestore();
		}
	});

	it('still hands a 422 error bag (no page) to onError', async () => {
		router.init(resolver, { Component, page: page('/') });
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(JSON.stringify({ errors: { title: 'Required' } }), {
				status: 422,
				headers: { 'Content-Type': 'application/json' },
			}),
		);
		const onError = vi.fn();
		await router.post('/posts', { title: '' }, { onError });
		expect(onError).toHaveBeenCalledWith({ title: 'Required' });
		expect(router.getState()?.page.component).toBe('Home');
	});
});

describe('<Link> and #anchors', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it('leaves same-page #anchors and other sites to the browser', async () => {
		const { render, fireEvent } = await import('@testing-library/react');
		const { Link } = await import('./Link');
		const { router } = await import('./router');
		const visit = vi.spyOn(router, 'get').mockResolvedValue(undefined);
		window.history.replaceState(null, '', '/pricing');

		const { getByText } = render(
			<>
				<Link href="#faq">faq</Link>
				<Link href="/pricing#plans">plans</Link>
				<Link href="https://example.com/x">external</Link>
				<Link href="/docs#install">docs</Link>
			</>,
		);
		for (const label of ['faq', 'plans', 'external']) {
			const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
			getByText(label).dispatchEvent(event);
			expect(event.defaultPrevented).toBe(false);
		}
		fireEvent.click(getByText('docs'));
		expect(visit).toHaveBeenCalledTimes(1);
		expect(visit.mock.calls[0][0]).toBe('/docs#install');
	});
});

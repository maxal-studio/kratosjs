import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/react';
import { Router, router as singleton } from './router';
import { Link } from './Link';
import type { PageResolver } from './pageResolver';
import type { ViewPage } from './protocol';

const nav = vi.hoisted(() => ({ navigateTo: vi.fn() }));
vi.mock('../utils/browserNavigation', () => nav);

const Component = () => null;
const resolver = { resolve: async () => Component } as unknown as PageResolver;
const page = (url: string): ViewPage => ({ component: 'Home', props: { url }, url, version: 'v1' });
const viewResponse = (body: ViewPage) =>
	new Response(JSON.stringify(body), { status: 200, headers: { 'X-Kratos-View': 'true' } });

/** fetch whose answers arrive after `delays[url]` ms; optionally ignores abort (a late response). */
function stubFetch(delays: Record<string, number>, honourAbort = true) {
	const signals: Record<string, AbortSignal | undefined> = {};
	vi.spyOn(globalThis, 'fetch').mockImplementation((input: any, init?: RequestInit) => {
		const url = String(input);
		signals[url] = init?.signal ?? undefined;
		return new Promise((resolve, reject) => {
			if (honourAbort) {
				init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
			}
			setTimeout(() => resolve(viewResponse(page(url))), delays[url] ?? 0);
		});
	});
	return signals;
}

describe('views router cancels superseded visits', () => {
	let router: Router;
	beforeEach(() => {
		window.history.replaceState(null, '', '/');
		window.scrollTo = vi.fn() as unknown as typeof window.scrollTo;
		router = new Router();
		router.init(resolver, { Component, page: page('/') });
	});
	afterEach(() => {
		router.dispose();
		vi.restoreAllMocks();
	});

	it('aborts the previous visit; the last click wins', async () => {
		const signals = stubFetch({ '/slow': 50, '/fast': 0 });
		const first = router.visit('/slow');
		const second = router.visit('/fast');
		await Promise.all([first, second]);
		expect(signals['/slow']?.aborted).toBe(true);
		expect(router.getState()?.page.url).toBe('/fast');
		expect(window.location.pathname).toBe('/fast');
	});

	it('drops a superseded answer even when the network delivers it anyway', async () => {
		stubFetch({ '/slow': 50, '/fast': 0 }, false);
		const first = router.visit('/slow');
		await router.visit('/fast');
		await first;
		expect(router.getState()?.page.url).toBe('/fast');
		expect(window.location.pathname).toBe('/fast');
	});

	it('a cancelled visit is not an error', async () => {
		stubFetch({ '/slow': 50, '/fast': 0 });
		const onError = vi.fn();
		router.on('error', onError);
		const first = router.visit('/slow');
		await router.visit('/fast');
		await expect(first).resolves.toBeUndefined();
		expect(onError).not.toHaveBeenCalled();
	});
});

describe('<Link> network failure', () => {
	afterEach(() => {
		vi.restoreAllMocks();
		nav.navigateTo.mockReset();
	});

	it('falls back to a normal page load when the visit fails', async () => {
		window.history.replaceState(null, '', '/');
		vi.spyOn(singleton, 'get').mockRejectedValue(new TypeError('Failed to fetch'));
		const { getByText } = render(<Link href="/docs?x=1#top">docs</Link>);
		fireEvent.click(getByText('docs'));
		await waitFor(() => expect(nav.navigateTo).toHaveBeenCalledWith('/docs?x=1#top'));
	});
});

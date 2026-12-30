import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { usePanelMetadata } from './usePanelMetadata';

const META = {
	id: 'admin',
	basePath: '/admin',
	resources: [{ slug: 'posts', label: 'Posts' }],
	pages: [],
	globalSearchAvailable: false,
};

afterEach(() => vi.unstubAllGlobals());

describe('usePanelMetadata', () => {
	it('renders navigation as soon as /meta arrives, then fills badges', async () => {
		let releaseBadges!: () => void;
		const badgesGate = new Promise<void>(r => (releaseBadges = r));
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				if (url.includes('/meta/badges')) {
					await badgesGate;
					return new Response(JSON.stringify({ resources: { posts: { value: 3 } } }));
				}
				return new Response(JSON.stringify(META));
			}),
		);

		const { result } = renderHook(() => usePanelMetadata('/api', undefined, 'en'));
		await waitFor(() => expect(result.current.loading).toBe(false));
		expect(result.current.metadata?.resources[0]).toMatchObject({ slug: 'posts', badge: null });

		releaseBadges();
		await waitFor(() => expect(result.current.metadata?.resources[0].badge).toBe(3));
	});

	it('a failing badges request does not block or break the panel', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) =>
				url.includes('/meta/badges') ? new Response('{}', { status: 500 }) : new Response(JSON.stringify(META)),
			),
		);
		const { result } = renderHook(() => usePanelMetadata('/api', undefined, 'en'));
		await waitFor(() => expect(result.current.loading).toBe(false));
		expect(result.current.error).toBeNull();
		expect(result.current.metadata?.resources).toHaveLength(1);
	});

	it('an answer that arrives late does not replace a newer number', async () => {
		let releaseFirst!: () => void;
		const gate = new Promise<void>(resolve => (releaseFirst = resolve));
		let asked = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				if (!url.includes('/meta/badges')) return new Response(JSON.stringify(META));
				const value = ++asked;
				if (value === 1) await gate;
				return new Response(JSON.stringify({ resources: { posts: { value } } }));
			}),
		);
		const { result } = renderHook(() => usePanelMetadata('/api', undefined, 'en'));
		await waitFor(() => expect(asked).toBe(1));
		window.dispatchEvent(
			new CustomEvent('kratosjs-refresh-badges', { detail: { changed: ['posts'], only: true } }),
		);
		await waitFor(() => expect(result.current.metadata?.resources[0].badge).toBe(2));
		releaseFirst();
		await new Promise(resolve => setTimeout(resolve, 20));
		expect(result.current.metadata?.resources[0].badge).toBe(2);
	});

	describe('asks for the badges again', () => {
		const asked: { url: URL; byItself: boolean }[] = [];
		let count = 1;
		const start = async (navigation = {}) => {
			asked.length = 0;
			vi.stubGlobal(
				'fetch',
				vi.fn(async (url: string, init?: RequestInit) => {
					if (!url.includes('/meta/badges')) return new Response(JSON.stringify({ ...META, navigation }));
					asked.push({
						url: new URL(url, 'http://localhost'),
						byItself: new Headers(init?.headers).get('X-KratosJs-Background') === '1',
					});
					return new Response(JSON.stringify({ resources: { posts: { value: count++ } } }));
				}),
			);
			const hook = renderHook(() => usePanelMetadata('/api', undefined, 'en'));
			await vi.waitFor(() => expect(hook.result.current.metadata?.resources[0].badge).toBeGreaterThan(0));
			return hook;
		};
		afterEach(() => vi.useRealTimers());

		it('when the window comes to the front, once a minute at most', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			await start();
			window.dispatchEvent(new Event('focus'));
			expect(asked).toHaveLength(1);
			vi.setSystemTime(Date.now() + 61_000);
			window.dispatchEvent(new Event('focus'));
			window.dispatchEvent(new Event('focus'));
			expect(asked).toHaveLength(2);
			expect(asked[1].byItself).toBe(false);
		});

		it('at the interval of the panel, marked as not asked by the user', async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			await start({ badgesEvery: 60 });
			await vi.advanceTimersByTimeAsync(121_000);
			expect(asked.length).toBeGreaterThanOrEqual(2);
			expect(asked.slice(1).every(request => request.byItself)).toBe(true);
		});

		it('only what changed, when the answer to a write names it', async () => {
			await start();
			window.dispatchEvent(
				new CustomEvent('kratosjs-refresh-badges', { detail: { changed: ['posts'], only: true } }),
			);
			await waitFor(() => expect(asked).toHaveLength(2));
			expect(asked[1].url.search).toBe('?resources=posts&pages=posts&changed=posts');
		});
	});
});

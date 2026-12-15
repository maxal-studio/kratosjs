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
});

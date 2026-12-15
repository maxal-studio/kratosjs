import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { createServerRenderer } from '../server';
import { Head } from './head';

// KJS-19: after hydration each head tag exists once — the client adopts the
// server-rendered tags instead of adding twins.

function SeoPage({ title, description }: { title: string; description: string }) {
	return (
		<Head>
			<title>{title}</title>
			<meta name="description" content={description} />
			<meta property="og:title" content={title} />
			<link rel="canonical" href="https://example.com/" />
		</Head>
	);
}

async function serverHead(): Promise<string> {
	const renderPage = createServerRenderer({
		pages: { Home: () => <SeoPage title="Home" description="Welcome" /> },
	});
	const { headTags } = await renderPage({ component: 'Home', props: {}, url: '/', version: null });
	return headTags;
}

afterEach(() => {
	document.head.innerHTML = '';
});

describe('<Head> hydration', () => {
	it('marks server-rendered head tags', async () => {
		const tags = await serverHead();
		expect(tags).toContain('<meta name="description" content="Welcome" data-kratos-head=""/>');
		expect(tags).toContain('data-kratos-head=""');
	});

	it('adopts server-rendered tags instead of duplicating them', async () => {
		document.head.innerHTML = await serverHead();
		const view = render(<SeoPage title="Home" description="Welcome" />);

		expect(document.head.querySelectorAll('meta[name="description"]')).toHaveLength(1);
		expect(document.head.querySelectorAll('meta[property="og:title"]')).toHaveLength(1);
		expect(document.head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);

		// Next page: the adopted tags are replaced, never doubled
		view.rerender(<SeoPage title="About" description="About us" />);
		const description = document.head.querySelectorAll('meta[name="description"]');
		expect(description).toHaveLength(1);
		expect(description[0].getAttribute('content')).toBe('About us');

		view.unmount();
		expect(document.head.querySelectorAll('meta[name="description"]')).toHaveLength(0);
	});

	it('overrides a template default and restores it on unmount', () => {
		document.head.innerHTML = '<meta name="description" content="Site default">';
		const view = render(<SeoPage title="Home" description="Page text" />);
		const tags = document.head.querySelectorAll('meta[name="description"]');
		expect(tags).toHaveLength(1);
		expect(tags[0].getAttribute('content')).toBe('Page text');

		view.unmount();
		const restored = document.head.querySelectorAll('meta[name="description"]');
		expect(restored).toHaveLength(1);
		expect(restored[0].getAttribute('content')).toBe('Site default');
	});

	it('keeps tags without an identity and multi-valued links side by side', () => {
		render(
			<Head>
				<link rel="alternate" hrefLang="en" href="/en" />
				<link rel="alternate" hrefLang="de" href="/de" />
				<link rel="stylesheet" href="/a.css" />
				<link rel="stylesheet" href="/b.css" />
			</Head>,
		);
		expect(document.head.querySelectorAll('link[rel="alternate"]')).toHaveLength(2);
		expect(document.head.querySelectorAll('link[rel="stylesheet"]')).toHaveLength(2);
	});
});

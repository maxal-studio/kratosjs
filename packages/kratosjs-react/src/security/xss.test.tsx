import { afterEach, describe, expect, it } from 'vitest';
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { MemoryRouter } from 'react-router-dom';
import { PanelMetadataProvider } from '../contexts/PanelMetadataContext';
import { ResourceModalProvider } from '../contexts/ResourceModalContext';
import { ModalDrawer } from '../components/ModalDrawer';
import { GlobalSearch } from '../components/GlobalSearch';
import { SelectField } from '../components/SelectField';
import { RichEditorField } from '../components/RichEditorField';
import { TextInputField } from '../components/TextInputField';
import { TextareaField } from '../components/TextareaField';
import { TagsInputField } from '../components/TagsInputField';
import { TextColumnComponent } from '../components/columns/TextColumnComponent';
import { SafeHtml } from '../components/utils/SafeHtml';
import { stripHtml } from '../utils/tableFormatters';
import { mockFetch, restoreFetch } from '../test/mockFetch';

// Stored XSS: record data (titles, labels, rich text) must never reach the DOM as live
// markup. Titles/labels are rendered as text; HTML content goes through DOMPurify.
const PAYLOAD = '<img src=x onerror=alert(1)>';

function hasLiveHandler(root: ParentNode = document) {
	return root.querySelector('img[onerror]') !== null;
}

function WithForm({ children, defaults = {} }: { children: React.ReactNode; defaults?: Record<string, unknown> }) {
	const methods = useForm({ defaultValues: defaults });
	return <FormProvider {...methods}>{children}</FormProvider>;
}

afterEach(() => restoreFetch());

describe('stored XSS: titles and labels render as text', () => {
	it('ModalDrawer title (e.g. "Editing {title}") is text', () => {
		render(
			<ResourceModalProvider>
				<ModalDrawer isOpen onClose={() => {}} title={`Editing ${PAYLOAD}`}>
					<div />
				</ModalDrawer>
			</ResourceModalProvider>,
		);
		expect(hasLiveHandler()).toBe(false);
		expect(screen.getByText(`Editing ${PAYLOAD}`)).toBeInTheDocument();
	});

	it('GlobalSearch result titles are text', async () => {
		mockFetch([
			{
				match: '/global-search',
				body: {
					posts: { label: 'Post', pluralLabel: 'Posts', results: [{ _id: '1', title: PAYLOAD, record: {} }] },
				},
			},
		]);
		render(
			<MemoryRouter>
				<PanelMetadataProvider resources={[]} pages={[]}>
					<ResourceModalProvider>
						<GlobalSearch apiBaseUrl="/api" />
					</ResourceModalProvider>
				</PanelMetadataProvider>
			</MemoryRouter>,
		);
		act(() => {
			fireEvent.keyDown(document, { key: 'k', metaKey: true });
		});
		const input = await screen.findByPlaceholderText(/search/i);
		fireEvent.change(input, { target: { value: 'xy' } });
		await screen.findByText(PAYLOAD, {}, { timeout: 2000 });
		expect(hasLiveHandler()).toBe(false);
	});

	it('SelectField option and chip labels are text', () => {
		render(
			<WithForm defaults={{ tags: ['a'] }}>
				<SelectField name="tags" label="Tags" multiple options={{ a: PAYLOAD, b: PAYLOAD }} />
			</WithForm>,
		);
		expect(hasLiveHandler()).toBe(false);
		expect(screen.getAllByText(PAYLOAD).length).toBeGreaterThan(0);
	});

	it('SelectField relationship view labels are text', async () => {
		mockFetch([
			{ match: '/authors/list', body: { data: [{ id: '1', name: PAYLOAD }] } },
			{ match: '/authors/1', body: { data: { id: '1', name: PAYLOAD } } },
		]);
		render(
			<SelectField
				name="author"
				mode="view"
				label="Author"
				value="1"
				relationship={{ name: 'author', resource: 'authors', titleAttribute: 'name' } as any}
				{...({ apiBaseUrl: '/api' } as any)}
			/>,
		);
		await screen.findByText(PAYLOAD);
		expect(hasLiveHandler()).toBe(false);
	});
});

describe('stored XSS: HTML content is sanitised', () => {
	it('SafeHtml strips event handlers and scripts but keeps formatting', () => {
		const { container } = render(<SafeHtml html={`<p><b>bold</b>${PAYLOAD}<script>alert(2)</script></p>`} />);
		expect(hasLiveHandler(container)).toBe(false);
		expect(container.querySelector('script')).toBeNull();
		expect(container.querySelector('b')?.textContent).toBe('bold');
	});

	it('SafeHtml drops javascript: links', () => {
		const { container } = render(<SafeHtml html={'<a href="javascript:alert(1)">x</a>'} />);
		expect(container.querySelector('a')?.getAttribute('href') ?? null).toBeNull();
	});

	it('RichEditorField view mode', () => {
		const { container } = render(
			<RichEditorField name="body" label="Body" mode="view" value={`<p>hi</p>${PAYLOAD}`} />,
		);
		expect(hasLiveHandler(container)).toBe(false);
		expect(container.querySelector('p')?.textContent).toBe('hi');
	});

	it('TextInput / Textarea / Tags view with renderHtml', () => {
		const { container } = render(
			<>
				<TextInputField name="a" mode="view" renderHtml value={PAYLOAD} />
				<TextareaField name="b" mode="view" renderHtml value={PAYLOAD} />
				<TagsInputField name="c" mode="view" renderHtml value={[PAYLOAD]} />
			</>,
		);
		expect(hasLiveHandler(container)).toBe(false);
	});

	it('TextColumn with stripHtml: false', () => {
		const { container } = render(
			<>
				<TextColumnComponent
					column={{ name: 't', stripHtml: false } as any}
					record={{ t: PAYLOAD }}
					rowIndex={0}
				/>
				<TextColumnComponent
					column={{ name: 't', stripHtml: false, badge: true } as any}
					record={{ t: PAYLOAD }}
					rowIndex={0}
				/>
				<TextColumnComponent
					column={{ name: 't', stripHtml: false, bulleted: true } as any}
					record={{ t: [PAYLOAD] }}
					rowIndex={0}
				/>
			</>,
		);
		expect(hasLiveHandler(container)).toBe(false);
	});

	it('stripHtml parses in an inert document, never the live one', () => {
		const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
		let liveParse = false;
		Object.defineProperty(Element.prototype, 'innerHTML', {
			configurable: true,
			get: desc.get,
			set(this: Element, v: string) {
				if (this.ownerDocument === document) liveParse = true;
				desc.set!.call(this, v);
			},
		});
		try {
			expect(stripHtml(`a${PAYLOAD}<b>b</b>`)).toBe('ab');
		} finally {
			Object.defineProperty(Element.prototype, 'innerHTML', desc);
		}
		expect(liveParse).toBe(false);
	});
});

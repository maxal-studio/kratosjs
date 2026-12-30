import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { SelectField } from './SelectField';

interface Call {
	url: string;
	method: string;
	body: any;
	signal?: AbortSignal | null;
}

const AUTHORS: Record<string, { id: string; name: string }> = {
	'1': { id: '1', name: 'Ada' },
	'2': { id: '2', name: 'Grace' },
	'3': { id: '3', name: 'Linus' },
};

/** fetch stub: /authors/list answers with the records matching filters.id (or none), after `delay` ms. */
function stubFetch(delay = 0) {
	const calls: Call[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((url: string, init: RequestInit = {}) => {
			const method = (init.method || 'GET').toUpperCase();
			const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
			calls.push({ url, method, body, signal: init.signal });
			return new Promise<Response>((resolve, reject) => {
				init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
				setTimeout(() => {
					let payload: unknown = { message: 'not found' };
					let status = 404;
					if (url.endsWith('/authors/list')) {
						const ids: string[] | undefined = body?.filters?.id;
						payload = { data: ids ? ids.map(id => AUTHORS[id]).filter(Boolean) : [] };
						status = 200;
					} else {
						const m = url.match(/\/authors\/(\w+)$/);
						if (m && AUTHORS[m[1]]) {
							payload = { data: AUTHORS[m[1]] };
							status = 200;
						}
					}
					resolve(new Response(JSON.stringify(payload), { status }));
				}, delay);
			});
		}),
	);
	return calls;
}

function WithForm({ children, defaults }: { children: React.ReactNode; defaults: Record<string, unknown> }) {
	const methods = useForm({ defaultValues: defaults });
	return <FormProvider {...methods}>{children}</FormProvider>;
}

const relationship = { name: 'authors', resource: 'authors', titleAttribute: 'name' } as any;
const extra = { apiBaseUrl: '/api' } as any;

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('SelectField relationship loading', () => {
	it('loads selected records with one list request filtered by primary key (edit mode)', async () => {
		const calls = stubFetch();
		render(
			<WithForm defaults={{ authors: ['1', '2', '3'] }}>
				<SelectField name="authors" label="Authors" multiple relationship={relationship} {...extra} />
			</WithForm>,
		);
		await screen.findByText('Linus');
		const byId = calls.filter(c => c.body?.filters?.id);
		expect(byId).toHaveLength(1);
		expect(byId[0]).toMatchObject({
			url: '/api/authors/list',
			method: 'POST',
			body: { filters: { id: ['1', '2', '3'] }, perPage: 3 },
		});
		expect(calls.filter(c => c.method === 'GET')).toHaveLength(0);
	});

	it('loads selected records with one list request (view mode)', async () => {
		const calls = stubFetch();
		render(
			<SelectField
				name="authors"
				mode="view"
				multiple
				value={['1', '2']}
				relationship={relationship}
				{...extra}
			/>,
		);
		await screen.findByText('Ada, Grace');
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			method: 'POST',
			body: { filters: { id: ['1', '2'] }, perPage: 2 },
		});
	});

	it('does not refetch options on every render', async () => {
		const calls = stubFetch();
		render(
			<WithForm defaults={{ authors: ['1'] }}>
				<SelectField name="authors" label="Authors" multiple relationship={relationship} {...extra} />
			</WithForm>,
		);
		await screen.findByText('Ada');
		await new Promise(r => setTimeout(r, 100));
		const optionLoads = calls.filter(c => c.url.endsWith('/list') && !c.body?.filters);
		expect(optionLoads.length).toBeLessThanOrEqual(2);
	});

	it('aborts the previous option search when the term changes', async () => {
		const calls = stubFetch(1000);
		render(
			<WithForm defaults={{ authors: [] }}>
				<SelectField name="authors" label="Authors" multiple relationship={relationship} {...extra} />
			</WithForm>,
		);
		const input = screen.getByRole('combobox');
		fireEvent.change(input, { target: { value: 'a' } });
		await waitFor(() => expect(calls.some(c => c.body?.search === 'a')).toBe(true), { timeout: 1000 });
		act(() => {
			fireEvent.change(input, { target: { value: 'ab' } });
		});
		await waitFor(() => expect(calls.some(c => c.body?.search === 'ab')).toBe(true), { timeout: 1000 });
		const first = calls.find(c => c.body?.search === 'a')!;
		expect(first.signal?.aborted).toBe(true);
	});
});

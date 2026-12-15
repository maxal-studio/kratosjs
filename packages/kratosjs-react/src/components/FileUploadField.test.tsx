import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import type { ReactNode } from 'react';
import { FileUploadField } from './FileUploadField';

let formValues: () => Record<string, any> = () => ({});

function Form({ children }: { children: ReactNode }) {
	const methods = useForm();
	formValues = methods.getValues;
	return <FormProvider {...methods}>{children}</FormProvider>;
}

describe('FileUploadField upload receipts', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('sends the receipt and bucket from the upload answer when removing a fresh upload', async () => {
		const calls: { url: string; body: any }[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init: RequestInit) => {
				calls.push({ url, body: JSON.parse(String(init.body)) });
				const payload = url.endsWith('/media/upload')
					? { data: { url: '/uploads/a-1.png', key: 'a-1.png', bucket: 'local', receipt: 'r.sig' } }
					: { message: 'ok' };
				return new Response(JSON.stringify(payload), { status: 200 });
			}),
		);

		const { container } = render(
			<Form>
				<FileUploadField name="photo" label="Photo" apiBaseUrl="/api" />
			</Form>,
		);

		const input = container.querySelector('input[type="file"]') as HTMLInputElement;
		const file = new File(['x'], 'a.png', { type: 'image/png' });
		fireEvent.change(input, { target: { files: [file] } });

		await waitFor(() => expect(calls.some(c => c.url === '/api/media/upload')).toBe(true));
		const remove = await waitFor(() => {
			const button = container.querySelector('button[aria-label="Remove file"]') as HTMLButtonElement;
			expect(button).toBeTruthy();
			return button;
		});
		fireEvent.click(remove);

		await waitFor(() => expect(calls.some(c => c.url === '/api/media/delete')).toBe(true));
		const del = calls.find(c => c.url === '/api/media/delete')!;
		expect(del.body).toEqual({ key: 'a-1.png', bucket: 'local', receipt: 'r.sig' });
	});

	it('puts a fresh upload in the form value with its receipt, so the server stores it', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							data: { url: '/uploads/b-1.png', key: 'b-1.png', bucket: 'local', receipt: 'r2.sig' },
						}),
						{ status: 200 },
					),
			),
		);

		const { container } = render(
			<Form>
				<FileUploadField name="photo" label="Photo" apiBaseUrl="/api" />
			</Form>,
		);
		const input = container.querySelector('input[type="file"]') as HTMLInputElement;
		fireEvent.change(input, { target: { files: [new File(['x'], 'b.png', { type: 'image/png' })] } });

		await waitFor(() => expect(formValues().photo).toEqual({ key: 'b-1.png', bucket: 'local', receipt: 'r2.sig' }));
	});
});

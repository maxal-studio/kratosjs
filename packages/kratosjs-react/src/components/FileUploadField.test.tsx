import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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

describe('FileUploadField in a form that is submitted', () => {
	const onSubmit = vi.fn();
	/** Answers the uploads, in the order they were started. */
	let answers: Array<(status: number, body: unknown) => void> = [];
	let reset: (values?: any) => void;

	function SubmitForm({ children, defaults }: { children: ReactNode; defaults?: any }) {
		const methods = useForm({ defaultValues: defaults, mode: 'onChange' });
		formValues = methods.getValues;
		reset = methods.reset;
		return (
			<FormProvider {...methods}>
				<form onSubmit={methods.handleSubmit(data => onSubmit(data))}>
					{children}
					<button>Submit</button>
				</form>
			</FormProvider>
		);
	}

	const show = (props = {}, defaults?: any) => {
		vi.stubGlobal(
			'fetch',
			vi.fn((url: string) =>
				url.endsWith('/upload')
					? new Promise(resolve =>
							answers.push((status, body) => resolve(new Response(JSON.stringify(body), { status }))),
						)
					: Promise.resolve(new Response('{}')),
			),
		);
		return render(
			<SubmitForm defaults={defaults}>
				<FileUploadField type="fileUpload" name="f" label="Files" apiBaseUrl="/api" {...props} />
			</SubmitForm>,
		);
	};
	const choose = (...files: File[]) =>
		fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } });
	const png = (name: string) => new File(['x'], name, { type: 'image/png' });
	const uploaded = (key: string) => ({ data: { url: `/${key}`, key, receipt: `${key}.sig` } });
	const answer = async (index: number, status: number, body: unknown) => {
		await waitFor(() => expect(answers.length).toBeGreaterThan(index));
		await act(async () => answers[index](status, body));
	};
	const submit = () => act(async () => void fireEvent.click(screen.getByText('Submit')));

	afterEach(() => {
		vi.unstubAllGlobals();
		onSubmit.mockReset();
		answers = [];
	});

	it('is not submitted while a file uploads', async () => {
		show();
		choose(png('a.png'));
		await screen.findByText('Uploading…');
		expect(screen.queryByText(/still uploading/)).toBeNull();
		await submit();
		expect(screen.getByText(/A file is still uploading/)).toBeInTheDocument();
		expect(onSubmit).not.toHaveBeenCalled();
		await answer(0, 200, uploaded('a'));
		await waitFor(() => expect(screen.queryByText(/still uploading/)).toBeNull());
		await submit();
		expect(onSubmit).toHaveBeenCalledWith({ f: { key: 'a', receipt: 'a.sig' } });
	});

	it("shows the server's reason, and does not silently save the record without its file", async () => {
		show({}, { f: { key: 'old.png', url: '/old.png' } });
		await userEvent.click(await screen.findByRole('button', { name: 'Remove file' }));
		choose(png('new.png'));
		await answer(0, 422, { message: 'The disk is full' });
		expect(await screen.findByText('The disk is full')).toBeInTheDocument();
		await submit();
		expect(onSubmit).not.toHaveBeenCalled();
		// Another try takes the place of the failed one
		choose(png('new.png'));
		await answer(1, 200, uploaded('new'));
		await waitFor(() => expect(screen.queryByText('The disk is full')).toBeNull());
		await submit();
		expect(onSubmit).toHaveBeenCalledWith({ f: { key: 'new', receipt: 'new.sig' } });
	});

	it('removing and adding files during an upload counts', async () => {
		show(
			{ multiple: true },
			{
				f: [
					{ key: 'one', url: '/one' },
					{ key: 'two', url: '/two' },
				],
			},
		);
		await screen.findByText('two');
		choose(png('a.png'));
		await screen.findByText('Uploading…');
		await userEvent.click(screen.getByRole('button', { name: 'Remove file', description: 'one' }));
		choose(png('b.png'));
		await answer(0, 200, uploaded('a'));
		await answer(1, 200, uploaded('b'));
		await waitFor(() =>
			expect(formValues().f).toEqual(['two', { key: 'a', receipt: 'a.sig' }, { key: 'b', receipt: 'b.sig' }]),
		);
	});

	it('uploads the accepted files when another one is refused', async () => {
		show({ multiple: true, maxSize: 5, acceptedFileTypes: ['image/*'] });
		expect(screen.getByText('image/* • Max 5 kB')).toBeInTheDocument();
		const large = new File([new Uint8Array(6000)], 'large.png', { type: 'image/png' });
		choose(png('a.png'), large);
		expect(await screen.findByText('large.png: the file is larger than 5 kB')).toBeInTheDocument();
		await answer(0, 200, uploaded('a'));
		await waitFor(() => expect(formValues().f).toEqual([{ key: 'a', receipt: 'a.sig' }]));
	});

	it('says how many files fit, once', async () => {
		show();
		choose(png('a.png'), png('b.png'));
		expect(await screen.findByText('Only 1 more file can be added')).toBeInTheDocument();
	});

	it('shows the files of the form again when it is reset, and keeps receipts when it is shown again', async () => {
		show({}, { f: { key: 'old.png', url: '/old.png' } });
		await userEvent.click(await screen.findByRole('button', { name: 'Remove file' }));
		expect(screen.queryByText('old.png')).toBeNull();
		act(() => reset());
		expect(await screen.findByText('old.png')).toBeInTheDocument();
		act(() => reset({ f: { key: 'fresh', bucket: 'local', receipt: 'fresh.sig' } }));
		await screen.findByText('fresh');
		expect(formValues().f).toEqual({ key: 'fresh', bucket: 'local', receipt: 'fresh.sig' });
	});

	it('is named, gets the focus after a failed submit, and opens images with the keyboard', async () => {
		show({ validation: { rules: ['required'] } });
		const dropzone = screen.getByRole('button', { name: /^Files.*Click to upload or drag and drop/ });
		await submit();
		await waitFor(() => expect(dropzone).toHaveFocus());
		expect(dropzone).toHaveAccessibleDescription(/This field is required/);

		render(<FileUploadField type="fileUpload" name="v" label="Photo" mode="view" value="/p.png" />);
		screen.getByRole('button', { name: 'Open Photo 1' }).focus();
		await userEvent.keyboard('{Enter}');
		expect(screen.getByAltText('Photo')).toBeInTheDocument();
	});
});

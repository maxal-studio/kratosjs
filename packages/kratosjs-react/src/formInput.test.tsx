import { afterEach, describe, expect, it, vi } from 'vitest';
import React, { useRef, useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { FormProvider, useForm } from 'react-hook-form';
import { ResourceFormModal } from './components/modals/ResourceFormModal';
import { ResourceModalProvider } from './contexts/ResourceModalContext';
import { PanelMetadataProvider } from './contexts/PanelMetadataContext';
import { FieldRegistryProvider } from './contexts/FieldRegistryContext';
import { ConfirmProvider } from './components/ui/ConfirmDialog';
import { DateTimePickerField } from './components/DateTimePickerField';
import { RichEditorField } from './components/RichEditorField';
import { QueryBuilderFilterComponent } from './components/filters/QueryBuilderFilterComponent';
import { useFocusTrap } from './hooks/useFocusTrap';
import { mockFetch, restoreFetch } from './test/mockFetch';
import * as redirects from './utils/redirectHandler';

const API = 'http://api.test/admin';
let form: any;
function Form({ children, defaults }: { children: React.ReactNode; defaults: any }) {
	form = useForm({ defaultValues: defaults, mode: 'onChange' });
	return <FormProvider {...form}>{children}</FormProvider>;
}

/** The create form of a panel, which closes itself. */
function Drawer({ components, onClose }: { components: any[]; onClose: () => void }) {
	const [isOpen, setOpen] = useState(true);
	const close = () => {
		setOpen(false);
		onClose();
	};
	return (
		<MemoryRouter>
			<ResourceModalProvider>
				<PanelMetadataProvider resources={[{ slug: 'users', label: 'User' } as any]} pages={[]}>
					<FieldRegistryProvider>
						<ConfirmProvider>
							{isOpen && (
								<ResourceFormModal
									isOpen
									onClose={close}
									mode="create"
									resourceSlug="users"
									apiBaseUrl={API}
									formSchema={{ type: 'form', components } as any}
								/>
							)}
						</ConfirmProvider>
					</FieldRegistryProvider>
				</PanelMetadataProvider>
			</ResourceModalProvider>
		</MemoryRouter>
	);
}
const open = (components: any[]) => {
	const onClose = vi.fn();
	render(<Drawer components={components} onClose={onClose} />);
	return onClose;
};
const NAME = { type: 'text-input', name: 'name', label: 'Name' };
const FILE = { type: 'fileUpload', name: 'f', label: 'F' };
const chooseFile = (name = 'x.txt', type = 'text/plain') =>
	act(async () => {
		fireEvent.change(document.querySelector('input[type=file]')!, {
			target: { files: [new File(['x'], name, { type })] },
		});
		await new Promise(resolve => setTimeout(resolve, 20));
	});
/** Every request waits until `finish()`. */
function slowUpload(data: object) {
	let finish!: () => void;
	const gate = new Promise<void>(resolve => (finish = resolve));
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			await gate;
			return new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
		}),
	);
	return () =>
		act(async () => {
			finish();
			await new Promise(resolve => setTimeout(resolve, 50));
		});
}

afterEach(() => {
	restoreFetch();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

it('a saved form does not hold up its redirect to another site', async () => {
	mockFetch([{ match: '/users', method: 'POST', body: { data: { id: 9 }, redirect: 'https://pay.example.com' } }]);
	let held: boolean | undefined;
	vi.spyOn(redirects, 'handleRedirect').mockImplementation(() => {
		const leaving = new Event('beforeunload', { cancelable: true });
		window.dispatchEvent(leaving);
		held = leaving.defaultPrevented;
		return true;
	});
	const user = userEvent.setup();
	const onClose = open([NAME]);
	await user.type(screen.getByLabelText('Name'), 'New');
	await user.click(screen.getByRole('button', { name: 'Create' }));
	await waitFor(() => expect(held).toBe(false));
	expect(onClose).toHaveBeenCalledTimes(1);
});

it('a save that fails shows why, and can be tried again', async () => {
	const requests = mockFetch([{ match: '/users', method: 'POST', status: 500, body: { message: 'Boom' } }]);
	const user = userEvent.setup();
	const onClose = open([NAME]);
	await user.type(screen.getByLabelText('Name'), 'New');
	for (let i = 1; i < 3; i++) {
		await user.click(screen.getByRole('button', { name: 'Create' }));
		await waitFor(() => expect(requests).toHaveLength(i));
		expect((await screen.findAllByRole('alert')).some(alert => alert.textContent?.includes('Boom'))).toBe(true);
	}
	// (unmounting the message runs what its effect returned)
	await user.click(screen.getByRole('button', { name: 'Dismiss' }));
	expect(screen.getByLabelText('Name')).toHaveValue('New');
	expect(onClose).not.toHaveBeenCalled();
});

describe('a date and time of a Date property', () => {
	const show = (at: unknown, props = {}) => {
		vi.stubEnv('TZ', 'Asia/Tokyo');
		render(
			<Form defaults={{ at }}>
				<DateTimePickerField {...({ name: 'at', label: 'At', format: 'YYYY-MM-DD HH:mm', ...props } as any)} />
			</Form>,
		);
		return screen.getByLabelText('At');
	};
	const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });

	it('is sent as a moment, also when its default is a time on the wall', () => {
		const input = show('2026-01-01T09:00', { instant: true });
		expect(form.getValues('at')).toBe('2026-01-01T00:00:00.000Z');
		type(input, '2026-01-01T10:00');
		expect(form.getValues('at')).toBe('2026-01-01T01:00:00.000Z');
	});

	it.each([{ instant: true }, {}])('stays a moment after an unfinished year (%j)', props => {
		const input = show('2026-01-01T00:00:00.000Z', props);
		type(input, '20260-01-01T10:00');
		type(input, '2026-01-01T10:00');
		expect(form.getValues('at')).toBe('2026-01-01T01:00:00.000Z');
	});
});

describe('Reset', () => {
	it('takes a failed upload along', async () => {
		const requests = mockFetch([
			{ match: '/media/upload', method: 'POST', status: 413, body: { message: 'Too big' } },
			{ match: '/users', method: 'POST', body: { data: { id: 1 } } },
		]);
		const user = userEvent.setup();
		const onClose = open([NAME, FILE]);
		await chooseFile();
		await screen.findAllByText(/Too big/);
		await user.click(screen.getByRole('button', { name: 'Reset' }));
		expect(screen.queryByText(/x\.txt/)).toBeNull();
		await user.type(screen.getByLabelText('Name'), 'a');
		await user.click(screen.getByRole('button', { name: 'Create' }));
		await waitFor(() => expect(onClose).toHaveBeenCalled());
		expect(requests.at(-1)!.body).not.toHaveProperty('f.key');
	});

	it('a file that arrives afterwards is not taken', async () => {
		const finish = slowUpload({ key: 'k', url: 'u', receipt: 'r' });
		const user = userEvent.setup();
		open([NAME, FILE]);
		await chooseFile();
		await user.click(screen.getByRole('button', { name: 'Reset' }));
		await finish();
		expect(screen.queryByText(/x\.txt/)).toBeNull();
	});

	it('empties a tag that was not added', async () => {
		const user = userEvent.setup();
		open([{ type: 'tags-input', name: 't', label: 'Tags', suggestions: ['one'] }]);
		const input = screen.getByRole('combobox', { name: 'Tags' });
		await user.type(input, 'half');
		await user.click(screen.getByRole('button', { name: 'Reset' }));
		expect(input).toHaveValue('');
	});
});

it('a tag that is only typed counts as unsaved input', async () => {
	const user = userEvent.setup();
	const onClose = open([{ type: 'tags-input', name: 't', label: 'Tags' }]);
	await user.type(screen.getByLabelText('Tags', { selector: 'input' }), 'half');
	await user.keyboard('{Escape}');
	expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
	expect(onClose).not.toHaveBeenCalled();
});

it('without a separator only Enter adds a tag', async () => {
	const user = userEvent.setup();
	open([{ type: 'tags-input', name: 't', label: 'Tags', separator: '' }]);
	const input = screen.getByLabelText('Tags', { selector: 'input' });
	await user.type(input, 'abc');
	expect(input).toHaveValue('abc');
	await user.keyboard('{Enter}');
	expect(input).toHaveValue('');
	expect(screen.getByText('abc')).toBeInTheDocument();
});

it('Escape that ends the input of a character leaves the form open', () => {
	const onClose = open([NAME]);
	fireEvent.keyDown(screen.getByLabelText('Name'), { key: 'Escape', isComposing: true });
	expect(onClose).not.toHaveBeenCalled();
});

it('the HTML view waits for an upload, which goes into the text of the editor', async () => {
	const finish = slowUpload({ key: 'k', url: 'http://x/a.png' });
	// (the editor scrolls to the picture; jsdom has no layout)
	Object.assign(Range.prototype, {
		getClientRects: () => [],
		getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
	});
	render(
		<Form defaults={{ body: '<p>old</p>' }}>
			<RichEditorField
				{...({
					name: 'body',
					label: 'Body',
					toolbarButtons: ['image', 'htmlSource'],
					apiBaseUrl: API,
					resource: 'posts',
					htmlSource: true,
					fileAttachments: true,
				} as any)}
			/>
		</Form>,
	);
	const html = await screen.findByRole('button', { name: 'HTML Source' });
	await chooseFile('a.png', 'image/png');
	expect(html).toBeDisabled();
	await finish();
	expect(html).toBeEnabled();
	expect(form.getValues('body')).toContain('http://x/a.png');
});

it('a removed rule takes its text along', () => {
	const operators = [{ name: 'in', label: 'in' }];
	const constraints = [{ name: 'code', label: 'Code', dataType: 'text', operators }];
	const rule = (value: string[]) => ({
		type: 'code',
		dataType: 'text',
		data: { operator: 'in', settings: { field: 'code', value } },
	});
	render(
		<QueryBuilderFilterComponent
			filter={{ name: 'q', label: 'Q', constraints } as any}
			value={[rule(['a']), rule(['b'])]}
			onChange={() => {}}
		/>,
	);
	fireEvent.click(screen.getByRole('button', { name: /Q/ }));
	fireEvent.click(screen.getByRole('button', { name: /remove.*1/i }));
	const input = screen.getByRole('textbox');
	expect(input).toHaveValue('b');
	fireEvent.change(input, { target: { value: 'b, ' } });
	expect(input).toHaveValue('b, ');
});

it('Tab stays in a layer whose last button a narrow screen hides', () => {
	function Layer() {
		const layer = useRef<HTMLDivElement>(null);
		useFocusTrap(layer, true);
		return (
			<div ref={layer} tabIndex={-1}>
				<button>first</button>
				<button>last</button>
				<span style={{ display: 'none' }}>
					<button>hidden</button>
				</span>
			</div>
		);
	}
	render(<Layer />);
	screen.getByText('last').focus();
	fireEvent.keyDown(screen.getByText('last'), { key: 'Tab' });
	expect(screen.getByText('first')).toHaveFocus();
});

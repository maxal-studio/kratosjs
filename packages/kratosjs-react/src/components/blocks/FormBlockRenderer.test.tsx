import { afterEach, describe, expect, it } from 'vitest';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { FormBlockRenderer } from './FormBlockRenderer';
import { mockFetch, restoreFetch } from '../../test/mockFetch';

/**
 * Gamnoid #5 (client): a FormBlock posts to the submit URL the page answer gave it and
 * renders the blocks its onSubmit returned (with their widget data) under the form.
 */
const API = 'http://api.test/admin';

describe('FormBlockRenderer', () => {
	afterEach(() => restoreFetch());

	it('renders the returned blocks after a submit', async () => {
		const requests = mockFetch([
			{
				match: '/pages/support/blocks/lookup/submit',
				body: {
					message: 'Found',
					blocks: [{ type: 'widget', widget: { type: 'stats', name: 'accounts_total', label: 'Accounts' } }],
					widgetData: { accounts_total: 7 },
				},
			},
		]);
		const block = {
			type: 'form',
			name: 'lookup',
			submitUrl: 'pages/support/blocks/lookup/submit',
			form: { type: 'form', components: [{ type: 'text-input', name: 'email', label: 'Email' }] },
		};
		render(
			<MemoryRouter>
				<FormBlockRenderer block={block} apiBaseUrl={API} />
			</MemoryRouter>,
		);
		await userEvent.type(screen.getByLabelText(/email/i), 'a@example.com');
		await userEvent.click(screen.getByRole('button', { name: /submit|save/i }));

		await waitFor(() => expect(screen.getByTestId('form-block-result')).toBeInTheDocument());
		expect(requests.find(r => r.url.endsWith('/pages/support/blocks/lookup/submit'))?.body).toEqual({
			email: 'a@example.com',
		});
		expect(screen.getByText('Found')).toBeInTheDocument();
		expect(screen.getByText('Accounts')).toBeInTheDocument();
		expect(screen.getByText('7')).toBeInTheDocument();
	});

	it('says why a submit was refused, and marks the field', async () => {
		mockFetch([{ match: '/submit', status: 400, body: { message: 'No such account', field: 'email' } }]);
		const block = {
			type: 'form',
			form: { type: 'form', components: [{ type: 'text-input', name: 'email', label: 'Email' }] },
		};
		render(
			<MemoryRouter>
				<FormBlockRenderer block={block} apiBaseUrl={API} />
			</MemoryRouter>,
		);
		await userEvent.click(screen.getByRole('button', { name: /submit/i }));
		await waitFor(() => expect(screen.getByLabelText(/email/i)).toHaveAccessibleDescription('No such account'));
		expect(screen.getByRole('alert')).toHaveTextContent('No such account');
	});
});

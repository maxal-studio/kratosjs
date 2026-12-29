import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { FormBuilder, TextInput } from '@maxal_studio/kratosjs';
import { FieldRegistryProvider } from '../contexts/FieldRegistryContext';
import { ResourceModalProvider } from '../contexts/ResourceModalContext';
import { PanelMetadataProvider } from '../contexts/PanelMetadataContext';
import { ToastProvider } from './ui/Toast';
import { ConfirmProvider } from './ui/ConfirmDialog';
import { ResourceModalRenderer } from './ResourceModalRenderer';
import { clearSchemaCache } from '../api/schemaCache';
import { mockFetch, restoreFetch } from '../test/mockFetch';

beforeEach(() => clearSchemaCache());
afterEach(() => restoreFetch());

it('a saved form closes once, so the view it was opened from stays', async () => {
	const schema = FormBuilder.make()
		.schema([TextInput.make('title').label('Title')])
		.toJSON();
	mockFetch([
		{ match: '/schema/form', body: { schema, resource: 'Orders' } },
		{ match: '/orders/update/1', body: { data: { id: 1, title: 'A' }, metadata: {} } },
		{ match: '/orders/1', body: { data: { id: 1, title: 'A' }, metadata: {} } },
		{ match: '/csrf', body: { csrfToken: 't' } },
	]);
	const onClose = vi.fn();
	render(
		<MemoryRouter>
			<ToastProvider>
				<ConfirmProvider>
					<PanelMetadataProvider resources={[]} pages={[]}>
						<FieldRegistryProvider>
							<ResourceModalProvider>
								<ResourceModalRenderer
									modal={{ resource: 'orders', recordId: '1', mode: 'edit', depth: 1 } as any}
									apiBaseUrl="/api"
									onClose={onClose}
									onCloseAll={vi.fn()}
								/>
							</ResourceModalProvider>
						</FieldRegistryProvider>
					</PanelMetadataProvider>
				</ConfirmProvider>
			</ToastProvider>
		</MemoryRouter>,
	);
	await userEvent.click(await screen.findByRole('button', { name: /submit/i }));
	await waitFor(() => expect(onClose).toHaveBeenCalled());
	expect(onClose).toHaveBeenCalledTimes(1);
});

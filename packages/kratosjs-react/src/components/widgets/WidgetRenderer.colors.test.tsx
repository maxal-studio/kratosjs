import { describe, expect, it } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { renderHook, waitFor } from '@testing-library/react';
import { WidgetRenderer } from './WidgetRenderer';
import { useTableWidgets } from '../../table/hooks/useTableWidgets';
import type { TableApiClient } from '../../api/tableApi';

/**
 * Gamnoid #10 (client): the widgets answer carries `colors` computed on the server from
 * each widget's data (`Widget.color(fn)`); the table's widgets use them.
 */
describe('widget colours from the data', () => {
	it('useTableWidgets hands the colours of the answer over', async () => {
		let colors: Record<string, string> | undefined;
		const client = {
			fetchWidgets: async () => ({ widgets: { pending: 3 }, colors: { pending: 'text-red-600' } }),
		} as unknown as TableApiClient;
		const { result } = renderHook(() =>
			useTableWidgets({ apiClient: client, queryParams: {}, enabled: true, onColors: c => (colors = c) }),
		);
		await waitFor(() => expect(result.current).toEqual({ pending: 3 }));
		expect(colors).toEqual({ pending: 'text-red-600' });
	});

	it('a computed colour replaces the widget colour', () => {
		const { container } = render(
			<WidgetRenderer
				widgets={[{ type: 'stats', name: 'pending', label: 'Pending', color: 'text-blue-600' }]}
				widgetData={{ pending: 3 }}
				widgetColors={{ pending: 'text-red-600' }}
				expanded
				onExpandedChange={() => {}}
			/>,
		);
		expect(screen.getByText('3')).toBeInTheDocument();
		expect(container.querySelector('.text-red-600')).not.toBeNull();
		expect(container.querySelector('.text-blue-600')).toBeNull();
	});
});

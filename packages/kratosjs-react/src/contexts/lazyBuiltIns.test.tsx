import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { FieldRegistryContext } from './FieldRegistryContext';
import { useWidgetRegistry, WidgetRegistryProvider } from './WidgetRegistryContext';

// tiptap (rich editor) and chart.js (chart widget) are the two heaviest dependencies;
// the registries must reference them lazily so they land in their own chunks.
describe('lazy built-in field and widget', () => {
	it('registries do not statically import RichEditorField or ChartWidget', () => {
		const field = fs.readFileSync(path.join(__dirname, 'FieldRegistryContext.tsx'), 'utf8');
		const widget = fs.readFileSync(path.join(__dirname, 'WidgetRegistryContext.tsx'), 'utf8');
		expect(field).not.toMatch(/from '\.\.\/components\/RichEditorField'/);
		expect(widget).not.toMatch(/from '\.\.\/components\/widgets\/ChartWidget'/);
	});

	it('rich editor view mode renders without loading the editor', () => {
		function Probe() {
			const fields = React.useContext(FieldRegistryContext);
			const RichEditor = fields.richEditor;
			return <RichEditor name="body" label="Body" mode="view" value="<p>hello</p>" />;
		}
		const { container } = render(<Probe />);
		expect(container.querySelector('p')?.textContent).toBe('hello');
	});

	it('rich editor edit mode shows a fallback, then the editor', async () => {
		function Probe() {
			const fields = React.useContext(FieldRegistryContext);
			const methods = useForm({ defaultValues: { body: '<p>x</p>' } });
			const RichEditor = fields.richEditor;
			return (
				<FormProvider {...methods}>
					<RichEditor name="body" label="Body" />
				</FormProvider>
			);
		}
		render(<Probe />);
		expect(screen.getByRole('status')).toBeInTheDocument();
		expect(await screen.findByText('Body', {}, { timeout: 5000 })).toBeInTheDocument();
	});

	it('chart widget shows a fallback, then the chart widget', async () => {
		function Probe() {
			const Chart = useWidgetRegistry().chart;
			return <Chart widget={{ name: 'c', label: 'Sales', chartType: 'bar' }} data={[]} />;
		}
		render(
			<WidgetRegistryProvider>
				<Probe />
			</WidgetRegistryProvider>,
		);
		expect(screen.getByRole('status')).toBeInTheDocument();
		expect(await screen.findByText('Sales', {}, { timeout: 5000 })).toBeInTheDocument();
	});
});

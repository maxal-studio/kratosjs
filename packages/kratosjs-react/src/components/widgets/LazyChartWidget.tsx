import React, { lazy, Suspense } from 'react';
import type { ChartWidgetProps } from './ChartWidget';

// chart.js is only needed on pages that show a chart widget.
const ChartWidget = lazy(() => import('./ChartWidget').then(m => ({ default: m.ChartWidget })));

/** The registry's `chart` widget: a same-size placeholder while chart.js loads. */
export function LazyChartWidget(props: ChartWidgetProps) {
	return (
		<Suspense
			fallback={
				<div
					role="status"
					aria-busy="true"
					className="h-[10.5rem] animate-pulse rounded-xl border border-border bg-surface"
				/>
			}>
			<ChartWidget {...props} />
		</Suspense>
	);
}

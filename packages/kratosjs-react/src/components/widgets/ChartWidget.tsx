import React, { useMemo } from 'react';
import {
	Chart as ChartJS,
	CategoryScale,
	LinearScale,
	PointElement,
	LineElement,
	BarElement,
	ArcElement,
	Title,
	Tooltip,
	Legend,
	ChartOptions,
} from 'chart.js';
import { Line, Bar, Pie } from 'react-chartjs-2';
import { WidgetShell } from './WidgetShell';
import { ChartLegendPopover, ChartLegendItem } from './ChartLegendPopover';
import { translate } from '../../i18n/activeLocale';

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, BarElement, ArcElement, Title, Tooltip, Legend);

export interface ChartWidgetProps {
	widget: {
		name: string;
		label?: string;
		icon?: string;
		color?: string;
		chartType: 'line' | 'bar' | 'pie';
		showLegend?: boolean;
	};
	data: Array<{ label: string; value: number }> | null;
}

function readThemeColor(cssVar: string, fallback: string): string {
	if (typeof document === 'undefined') return fallback;
	const value = getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
	return value || fallback;
}

function getThemeColors() {
	const fallbackAccent = '59, 130, 246';
	const defaultPalette = ['#2563eb', '#059669', '#d97706', '#dc2626', '#52525b'];
	const defaultPaletteSoft = ['#dbeafe', '#d1fae5', '#fef3c7', '#fee2e2', '#f3f4f6'];

	if (typeof window === 'undefined' || typeof document === 'undefined') {
		return {
			accent: `rgb(${fallbackAccent})`,
			accentSoft: `rgba(${fallbackAccent}, 0.35)`,
			accentFaint: `rgba(${fallbackAccent}, 0.12)`,
			grid: 'rgba(148, 163, 184, 0.2)',
			tick: 'rgba(148, 163, 184, 0.85)',
			tooltipBg: 'rgba(15, 23, 42, 0.92)',
			surface: '#ffffff',
			palette: defaultPalette,
			paletteSoft: defaultPaletteSoft,
		};
	}

	const accent = readThemeColor('--kratos-accent', '#2563eb');
	const fgMuted = readThemeColor('--kratos-fg-muted', '#9ca3af');
	const surface = readThemeColor('--kratos-surface', '#151517');

	const palette = [
		readThemeColor('--kratos-accent', '#2563eb'),
		readThemeColor('--kratos-success', '#059669'),
		readThemeColor('--kratos-warning', '#d97706'),
		readThemeColor('--kratos-danger', '#dc2626'),
		readThemeColor('--kratos-fg-secondary', '#52525b'),
	];

	const paletteSoft = [
		readThemeColor('--kratos-accent-soft', '#dbeafe'),
		readThemeColor('--kratos-success-soft', '#d1fae5'),
		readThemeColor('--kratos-warning-soft', '#fef3c7'),
		readThemeColor('--kratos-danger-soft', '#fee2e2'),
		readThemeColor('--kratos-muted', '#f3f4f6'),
	];

	return {
		accent,
		accentSoft: readThemeColor('--kratos-accent-soft', '#dbeafe'),
		accentFaint: readThemeColor('--kratos-accent-soft', '#dbeafe'),
		grid: fgMuted,
		tick: fgMuted,
		tooltipBg: surface,
		surface,
		palette,
		paletteSoft,
	};
}

function colorForIndex(theme: ReturnType<typeof getThemeColors>, index: number, soft = false): string {
	const colors = soft ? theme.paletteSoft : theme.palette;
	return colors[index % colors.length] ?? colors[0];
}

/** Common labels (e.g. admin/editor roles) have the same colour in every chart. */
const SEMANTIC_COLORS = new Map([
	['admin', 3],
	['editor', 0],
	['active', 1],
	['inactive', 4],
	['published', 1],
	['draft', 4],
]);

/** The palette index of each label. No two labels share a colour while unused ones are left. */
export function colorIndexes(labels: string[], paletteSize: number): number[] {
	const used = new Set<number>();
	const indexes = labels.map(label => {
		const semantic = SEMANTIC_COLORS.get(String(label).toLowerCase());
		if (semantic === undefined || used.has(semantic)) return undefined;
		used.add(semantic);
		return semantic;
	});
	return indexes.map((index, position) => {
		if (index !== undefined) return index;
		for (let next = 0; next < paletteSize; next++) {
			if (used.has(next)) continue;
			used.add(next);
			return next;
		}
		return position % paletteSize;
	});
}

export function ChartWidget({ widget, data }: ChartWidgetProps) {
	const theme = useMemo(() => getThemeColors(), []);
	const showLegend = widget.showLegend ?? false;

	const colors = useMemo(
		() =>
			colorIndexes(
				(data ?? []).map(item => item.label),
				theme.palette.length,
			),
		[data, theme],
	);

	const legendItems = useMemo<ChartLegendItem[]>(() => {
		if (!data || data.length === 0) {
			return [];
		}

		if (widget.chartType === 'line') {
			return [{ label: widget.label || translate('core:widget.data_label'), color: theme.accent }];
		}

		return data.map((item, index) => ({ label: item.label, color: colorForIndex(theme, colors[index]) }));
	}, [data, widget.chartType, widget.label, theme]);

	const chartData = useMemo(() => {
		if (!data || data.length === 0) {
			return { labels: [], datasets: [] };
		}

		if (widget.chartType === 'pie') {
			return {
				labels: data.map(item => item.label),
				datasets: [
					{
						data: data.map(item => item.value),
						backgroundColor: colors.map(index => colorForIndex(theme, index)),
						// (parts of the same colour stay apart)
						borderColor: theme.surface,
						borderWidth: 2,
					},
				],
			};
		}

		if (widget.chartType === 'bar') {
			return {
				labels: data.map(item => item.label),
				datasets: [
					{
						label: widget.label || translate('core:widget.data_label'),
						data: data.map(item => item.value),
						backgroundColor: colors.map(index => colorForIndex(theme, index, true)),
						borderColor: colors.map(index => colorForIndex(theme, index)),
						borderWidth: 2,
						borderRadius: 6,
					},
				],
			};
		}

		return {
			labels: data.map(item => item.label),
			datasets: [
				{
					label: widget.label || translate('core:widget.data_label'),
					data: data.map(item => item.value),
					backgroundColor: theme.accentFaint,
					borderColor: theme.accent,
					borderWidth: 2,
					fill: true,
					tension: 0.35,
					pointRadius: 3,
					pointHoverRadius: 4,
					pointBackgroundColor: theme.accent,
				},
			],
		};
	}, [data, widget.label, widget.chartType, theme, colors]);

	const options: ChartOptions<'line' | 'bar' | 'pie'> = useMemo(() => {
		if (widget.chartType === 'pie') {
			return {
				responsive: true,
				maintainAspectRatio: false,
				plugins: {
					// Legend is surfaced via the header popover (ChartLegendPopover) so it never consumes chart height.
					legend: { display: false },
					tooltip: {
						backgroundColor: theme.tooltipBg,
						titleColor: theme.tick,
						bodyColor: theme.tick,
						borderColor: theme.grid,
						borderWidth: 1,
						padding: 10,
					},
				},
			};
		}

		return {
			responsive: true,
			maintainAspectRatio: false,
			plugins: {
				legend: { display: false },
				tooltip: {
					backgroundColor: theme.tooltipBg,
					titleColor: theme.tick,
					bodyColor: theme.tick,
					borderColor: theme.grid,
					borderWidth: 1,
					padding: 10,
					displayColors: false,
				},
			},
			scales: {
				x: {
					display: false,
					grid: { display: false },
					ticks: { display: false },
				},
				y: {
					beginAtZero: true,
					grid: { color: `${theme.grid}33` },
					ticks: { color: theme.tick, maxTicksLimit: 4, font: { size: 10 } },
					border: { display: false },
				},
			},
		};
	}, [widget.chartType, theme]);

	const ChartComponent = widget.chartType === 'line' ? Line : widget.chartType === 'bar' ? Bar : Pie;
	const legendAction = showLegend ? <ChartLegendPopover items={legendItems} /> : undefined;

	if (!data || data.length === 0) {
		return (
			<WidgetShell label={widget.label} icon={widget.icon} className={widget.color}>
				<div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border/70 bg-base/40 px-3 py-6">
					<p className="text-sm text-fg-muted">{translate('core:state.no_data')}</p>
				</div>
			</WidgetShell>
		);
	}

	return (
		<WidgetShell label={widget.label} icon={widget.icon} headerAction={legendAction} className={widget.color}>
			<div className="min-h-0 flex-1">
				<ChartComponent data={chartData} options={options as any} />
			</div>
		</WidgetShell>
	);
}

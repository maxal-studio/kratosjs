import React, { useId, useState } from 'react';
import { SerializedFilter } from '@maxal_studio/kratosjs';
import { cn } from '../../utils/classNames';
import { PillButton } from '../ui/PillButton';
import { formatDay } from '../../utils/tableFormatters';
import { FilterPopup } from './FilterPopup';
import { useFilterDraft } from './filterDrafts';
import { translate } from '../../i18n/activeLocale';

/** Date filter value sent to API: always from/to (YYYY-MM-DD) */
export type DateFilterValue = undefined | { from?: string; to?: string };

// Labels are catalog keys (not literals): translating here at module load would
// freeze them to the default locale, so they're resolved at render time instead.
const PRESET_OPTIONS: {
	value: 'today' | 'yesterday' | 'this_week' | 'this_month' | 'this_year' | 'custom';
	labelKey: string;
}[] = [
	{ value: 'today', labelKey: 'core:filters.preset_today' },
	{ value: 'yesterday', labelKey: 'core:filters.preset_yesterday' },
	{ value: 'this_week', labelKey: 'core:filters.preset_this_week' },
	{ value: 'this_month', labelKey: 'core:filters.preset_this_month' },
	{ value: 'this_year', labelKey: 'core:filters.preset_this_year' },
	{ value: 'custom', labelKey: 'core:filters.preset_custom' },
];

const pad = (n: number) => String(n).padStart(2, '0');
const toDateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/**
 * Compute from/to (YYYY-MM-DD) for a preset using the user's local time.
 */
function getDateRangeForPreset(preset: string): { from: string; to: string } | null {
	const now = new Date();

	switch (preset) {
		case 'today': {
			const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
			const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
			return { from: toDateStr(start), to: toDateStr(end) };
		}
		case 'yesterday': {
			const y = new Date(now);
			y.setDate(y.getDate() - 1);
			const start = new Date(y.getFullYear(), y.getMonth(), y.getDate());
			const end = new Date(y.getFullYear(), y.getMonth(), y.getDate(), 23, 59, 59, 999);
			return { from: toDateStr(start), to: toDateStr(end) };
		}
		case 'this_week': {
			const day = now.getDay();
			const diff = day === 0 ? -6 : 1 - day;
			const monday = new Date(now);
			monday.setDate(monday.getDate() + diff);
			const start = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate());
			const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
			return { from: toDateStr(start), to: toDateStr(end) };
		}
		case 'this_month': {
			const start = new Date(now.getFullYear(), now.getMonth(), 1);
			const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
			return { from: toDateStr(start), to: toDateStr(end) };
		}
		case 'this_year': {
			const start = new Date(now.getFullYear(), 0, 1);
			const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
			return { from: toDateStr(start), to: toDateStr(end) };
		}
		default:
			return null;
	}
}

/** Infer which preset matches the current from/to (for display and reopening popup). */
function inferPresetFromValue(
	value: DateFilterValue,
): 'today' | 'yesterday' | 'this_week' | 'this_month' | 'this_year' | 'custom' {
	if (!value || (typeof value === 'object' && !value.from && !value.to)) return 'custom';
	const from = (value as any).from;
	const to = (value as any).to;
	if (!from && !to) return 'custom';
	for (const preset of ['today', 'yesterday', 'this_week', 'this_month', 'this_year'] as const) {
		const range = getDateRangeForPreset(preset);
		if (range && range.from === from && range.to === to) return preset;
	}
	return 'custom';
}

function getPresetLabel(preset: string): string {
	const opt = PRESET_OPTIONS.find(o => o.value === preset);
	return opt ? translate(opt.labelKey) : preset;
}

interface DateFilterProps {
	filter: SerializedFilter;
	value?: DateFilterValue;
	onChange: (value: DateFilterValue) => void;
	embedded?: boolean;
}

export function DateFilterComponent({ filter, value, onChange, embedded = false }: DateFilterProps) {
	const [isOpen, setIsOpen] = useState(false);
	const inferredPreset = value && (value.from || value.to) ? inferPresetFromValue(value) : 'custom';
	const customFrom = (value && (value as any).from) || '';
	const customTo = (value && (value as any).to) || '';
	const [localPreset, setLocalPreset] = useState<
		'today' | 'yesterday' | 'this_week' | 'this_month' | 'this_year' | 'custom'
	>(inferredPreset);
	const [localFromDate, setLocalFromDate] = useState(customFrom);
	const [localToDate, setLocalToDate] = useState(customTo);

	const hasValue = value !== undefined && !!((value as any).from || (value as any).to);

	const formatDisplay = (): string => {
		if (!value || typeof value !== 'object') return '';
		const from = value.from && formatDay(value.from);
		const to = value.to && formatDay(value.to);
		if (from && to) return `${from} – ${to}`;
		if (from) return translate('core:filters.from_value', { date: from });
		if (to) return translate('core:filters.until_value', { date: to });
		return '';
	};

	const clearFilter = () => {
		setLocalPreset('custom');
		setLocalFromDate('');
		setLocalToDate('');
		onChange(undefined);
		setIsOpen(false);
	};

	/** What the popup says now */
	const draft = (): DateFilterValue => {
		if (localPreset !== 'custom') return getDateRangeForPreset(localPreset) ?? undefined;
		const from = localFromDate || undefined;
		const to = localToDate || undefined;
		return from || to ? { from, to } : undefined;
	};

	const applyChanges = () => {
		onChange(draft());
		setIsOpen(false);
	};

	const applyDraft = () => {
		const next = draft();
		if ((next?.from || '') !== customFrom || (next?.to || '') !== customTo) applyChanges();
		else setIsOpen(false);
	};
	useFilterDraft(isOpen && embedded, applyDraft);

	const handleToggle = () => {
		if (isOpen) return applyDraft();
		setLocalPreset(inferredPreset);
		setLocalFromDate(customFrom);
		setLocalToDate(customTo);
		setIsOpen(true);
	};

	const id = useId();
	const label = filter.label || filter.name;
	const inputClass = cn(
		'w-full h-10 px-3 text-sm rounded-lg border transition-colors',
		'bg-input text-fg border-input-border',
		'focus:outline-none focus:ring-2 focus:ring-ring focus:border-accent',
	);

	return (
		<div className="space-y-1.5">
			<span className="block text-sm font-medium text-fg">{label}</span>
			<FilterPopup
				label={label}
				text={
					hasValue
						? inferredPreset !== 'custom'
							? getPresetLabel(inferredPreset)
							: formatDisplay()
						: filter.placeholder || translate('core:filters.select_range')
				}
				count={hasValue ? 1 : 0}
				isOpen={isOpen}
				onToggle={handleToggle}
				onClose={() => setIsOpen(false)}
				embedded={embedded}
				popupClassName="fixed inset-x-4 top-1/2 mx-auto max-w-sm -translate-y-1/2 sm:absolute sm:inset-x-0 sm:top-full sm:mt-2 sm:max-w-none sm:translate-y-0">
				<div className="p-4 space-y-3">
					{/* Preset dropdown */}
					<div>
						<label htmlFor={`${id}range`} className="block text-xs font-medium text-fg-secondary mb-1.5">
							{translate('core:filters.range')}
						</label>
						<select
							id={`${id}range`}
							value={localPreset}
							onChange={e => setLocalPreset(e.target.value as any)}
							className={inputClass}>
							{PRESET_OPTIONS.map(opt => (
								<option key={opt.value} value={opt.value}>
									{translate(opt.labelKey)}
								</option>
							))}
						</select>
					</div>

					{/* Custom from/to - only when Custom is selected */}
					{localPreset === 'custom' && (
						<>
							<div className="relative">
								<label
									htmlFor={`${id}from`}
									className="block text-xs font-medium text-fg-secondary mb-1.5">
									{translate('core:filters.label_from')}
								</label>
								<input
									id={`${id}from`}
									type="date"
									value={localFromDate}
									onChange={e => setLocalFromDate(e.target.value)}
									className={inputClass}
								/>
							</div>
							<div className="relative">
								<label
									htmlFor={`${id}to`}
									className="block text-xs font-medium text-fg-secondary mb-1.5">
									{translate('core:filters.label_to')}
								</label>
								<input
									id={`${id}to`}
									type="date"
									value={localToDate}
									onChange={e => setLocalToDate(e.target.value)}
									className={inputClass}
								/>
							</div>
						</>
					)}
				</div>

				<div className="flex items-center justify-between p-4 border-t border-border shrink-0">
					<button
						onClick={clearFilter}
						type="button"
						className="text-sm font-medium text-fg-secondary hover:text-fg">
						{translate('core:common.clear')}
					</button>
					<PillButton type="button" variant="primary" onClick={applyChanges}>
						{translate('core:common.apply')}
					</PillButton>
				</div>
			</FilterPopup>
		</div>
	);
}

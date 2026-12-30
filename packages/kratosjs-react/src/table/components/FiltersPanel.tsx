import React, { useId, useRef, useState } from 'react';
import { SerializedFilter } from '@maxal_studio/kratosjs';
import { Filter, ChevronDown } from 'lucide-react';
import { cn } from '../../utils/classNames';
import { Select } from '../../components/ui/Select';
import { Label } from '../../components/ui/Label';
import { PillButton } from '../../components/ui/PillButton';
import { QueryBuilderFilterComponent } from '../../components/filters/QueryBuilderFilterComponent';
import { CustomFilterComponent } from '../../components/filters/CustomFilterComponent';
import { DateFilterComponent } from '../../components/filters/DateFilterComponent';
import { FilterDraftsContext } from '../../components/filters/filterDrafts';
import { ToolbarPopover } from './ToolbarPopover';
import { TableToolbarButton } from './TableToolbarButton';
import { translate } from '../../i18n/activeLocale';

interface FilterFieldProps {
	filter: SerializedFilter;
	value: any;
	onChange: (value: any, isQueryBuilder?: boolean) => void;
	embedded?: boolean;
}

function FilterField({ filter, value, onChange, embedded }: FilterFieldProps) {
	const id = useId();
	const hasValue = value !== undefined && value !== '' && value !== null;

	if (filter.type === 'select') {
		return (
			<div className="space-y-1.5">
				<Label htmlFor={id}>{filter.label || filter.name}</Label>
				<Select
					id={id}
					value={value || ''}
					onChange={e => onChange(e.target.value || undefined)}
					active={hasValue}>
					<option value="">
						{filter.placeholder || translate('core:filters.all_of', { label: filter.label || filter.name })}
					</option>
					{filter.options &&
						Object.entries(filter.options).map(([val, label]) => (
							<option key={val} value={val}>
								{label as string}
							</option>
						))}
				</Select>
			</div>
		);
	}

	if (filter.type === 'ternary') {
		return (
			<div className="space-y-1.5">
				<Label htmlFor={id}>{filter.label || filter.name}</Label>
				<Select
					id={id}
					value={value !== undefined ? String(value) : ''}
					onChange={e => onChange(e.target.value === '' ? undefined : e.target.value === 'true')}
					active={hasValue}>
					<option value="">{filter.placeholder || translate('core:common.all')}</option>
					<option value="true">{filter.trueLabel || translate('core:common.yes')}</option>
					<option value="false">{filter.falseLabel || translate('core:common.no')}</option>
				</Select>
			</div>
		);
	}

	if (filter.type === 'date') {
		return <DateFilterComponent filter={filter} value={value} onChange={onChange} embedded={embedded} />;
	}

	if (filter.type === 'queryBuilder') {
		return (
			<div className="space-y-1.5">
				<Label>{filter.label || translate('core:filters.advanced_search')}</Label>
				<QueryBuilderFilterComponent
					filter={filter}
					value={value}
					onChange={value => onChange(value, true)}
					embedded={embedded}
				/>
			</div>
		);
	}

	if (filter.type === 'custom') {
		return (
			<div className="space-y-1.5">
				<Label>{filter.label || filter.name}</Label>
				<CustomFilterComponent filter={filter} value={value} onChange={onChange} embedded={embedded} />
			</div>
		);
	}

	return null;
}

export interface FiltersPanelProps {
	filters: SerializedFilter[];
	values: Record<string, any>;
	queryBuilderValues: Record<string, any[]>;
	onChange: (name: string, value: any, isQueryBuilder?: boolean) => void;
	onClear: () => void;
	layout: 'inline' | 'dropdown' | 'sidebar';
}

export function FiltersPanel({ filters, values, queryBuilderValues, onChange, onClear, layout }: FiltersPanelProps) {
	const [isOpen, setIsOpen] = useState(false);
	const anchor = useRef<HTMLDivElement>(null);
	const [drafts] = useState(() => new Set<() => void>());

	// A choice that was not applied in its own part of the panel counts too
	const close = () => {
		drafts.forEach(apply => apply());
		setIsOpen(false);
	};

	const regularCount = Object.keys(values).filter(key => values[key] !== undefined).length;
	const queryBuilderCount = Object.keys(queryBuilderValues).filter(
		key => queryBuilderValues[key] && queryBuilderValues[key].length > 0,
	).length;
	const activeCount = regularCount + queryBuilderCount;

	const fields = filters.map(filter => {
		const isQueryBuilder = filter.type === 'queryBuilder';
		const value = isQueryBuilder ? queryBuilderValues[filter.name] : values[filter.name];
		return (
			<FilterField
				key={filter.name}
				filter={filter}
				value={value}
				onChange={(value, isQB) => onChange(filter.name, value, isQB)}
				embedded={layout === 'dropdown'}
			/>
		);
	});

	// Inline layout — all filters visible in a card
	if (layout === 'inline') {
		return (
			<div className="rounded-xl border border-border bg-surface p-4">
				<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{fields}</div>
				{activeCount > 0 && (
					<div className="mt-4 flex justify-end border-t border-border/60 pt-4">
						<button
							type="button"
							onClick={onClear}
							className="text-sm font-medium text-accent-text transition-colors hover:text-accent-hover">
							{translate('core:filters.clear_all_filters')}
						</button>
					</div>
				)}
			</div>
		);
	}

	// Dropdown layout — filters behind a trigger button
	return (
		<div ref={anchor}>
			<TableToolbarButton
				onClick={() => (isOpen ? close() : setIsOpen(true))}
				icon={<Filter className="h-4 w-4" />}
				className={cn(activeCount > 0 && 'ring-2 ring-ring border-accent')}
				aria-haspopup="dialog"
				aria-expanded={isOpen}>
				<span>{translate('core:table.filters')}</span>
				{activeCount > 0 && (
					<span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-accent px-1.5 text-xs font-bold text-accent-fg">
						{activeCount}
					</span>
				)}
				<ChevronDown className={cn('h-4 w-4 transition-transform', isOpen && 'rotate-180')} />
			</TableToolbarButton>

			{isOpen && (
				<ToolbarPopover
					anchor={anchor}
					title={translate('core:table.filters')}
					closeLabel={translate('core:table.close_filters')}
					onClose={close}
					widthClass="sm:w-[min(480px,calc(100vw-2rem))]"
					footer={
						<>
							<button
								type="button"
								onClick={() => {
									onClear();
									setIsOpen(false);
								}}
								disabled={activeCount === 0}
								className="text-sm font-medium text-fg-secondary transition-colors hover:text-fg disabled:opacity-50">
								{translate('core:common.clear_all')}
							</button>
							<PillButton variant="primary" onClick={close}>
								{translate('core:common.done')}
							</PillButton>
						</>
					}>
					<FilterDraftsContext.Provider value={drafts}>
						<div className="space-y-4">{fields}</div>
					</FilterDraftsContext.Provider>
				</ToolbarPopover>
			)}
		</div>
	);
}

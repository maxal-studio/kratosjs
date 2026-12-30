import React, { useState } from 'react';
import { SerializedFilter } from '@maxal_studio/kratosjs';
import { cn } from '../../utils/classNames';
import { PillButton } from '../ui/PillButton';
import { FilterPopup } from './FilterPopup';
import { useFilterDraft } from './filterDrafts';
import { translate } from '../../i18n/activeLocale';

interface CustomFilterProps {
	filter: SerializedFilter;
	value?: string[];
	onChange: (value: string[] | undefined) => void;
	embedded?: boolean;
}

export function CustomFilterComponent({ filter, value, onChange, embedded = false }: CustomFilterProps) {
	const [isOpen, setIsOpen] = useState(false);
	const [localSelectedValues, setLocalSelectedValues] = useState<string[]>([]);
	const appliedValues = Array.isArray(value) ? value : value ? [value] : [];

	const options = filter.componentProps?.options || [];

	const toggleOption = (option: string) => {
		const newValues = localSelectedValues.includes(option)
			? localSelectedValues.filter(v => v !== option)
			: [...localSelectedValues, option];

		setLocalSelectedValues(newValues);
	};

	const clearAll = () => {
		setLocalSelectedValues([]);
		onChange(undefined);
		setIsOpen(false);
	};

	const applyChanges = () => {
		onChange(localSelectedValues.length > 0 ? localSelectedValues : undefined);
		setIsOpen(false);
	};

	const applyDraft = () => {
		if (JSON.stringify(localSelectedValues) !== JSON.stringify(appliedValues)) applyChanges();
		else setIsOpen(false);
	};
	useFilterDraft(isOpen && embedded, applyDraft);

	const handleToggle = () => {
		if (isOpen) return applyDraft();
		setLocalSelectedValues(appliedValues);
		setIsOpen(true);
	};

	return (
		<FilterPopup
			label={filter.label || filter.name}
			text={appliedValues.length > 0 ? appliedValues.join(', ') : translate('core:select.placeholder')}
			count={appliedValues.length}
			isOpen={isOpen}
			onToggle={handleToggle}
			onClose={() => setIsOpen(false)}
			embedded={embedded}
			popupClassName="absolute left-0 right-0 top-full mt-2 max-h-[400px]">
			<div className="p-2 overflow-y-auto flex-1">
				{options.map((option: string) => (
					<label
						key={option}
						className={cn(
							'flex items-center gap-3 px-3 py-2 rounded-md cursor-pointer transition-colors',
							'hover:bg-hover',
							localSelectedValues.includes(option) && 'bg-muted',
						)}>
						<input
							type="checkbox"
							checked={localSelectedValues.includes(option)}
							onChange={() => toggleOption(option)}
							className="w-4 h-4 shrink-0 accent-accent"
						/>
						<span className="text-sm text-fg capitalize">{option}</span>
					</label>
				))}
				{options.length === 0 && (
					<div className="px-3 py-4 text-center text-sm text-fg-secondary">
						{translate('core:filters.no_options')}
					</div>
				)}
			</div>

			<div className="flex items-center justify-between p-2 border-t border-border flex-shrink-0">
				<button
					onClick={clearAll}
					type="button"
					className="text-xs font-medium text-fg-secondary hover:text-fg"
					disabled={localSelectedValues.length === 0}>
					{translate('core:common.clear')}
				</button>
				<PillButton type="button" variant="primary" onClick={applyChanges}>
					{translate('core:common.apply')}
				</PillButton>
			</div>
		</FilterPopup>
	);
}

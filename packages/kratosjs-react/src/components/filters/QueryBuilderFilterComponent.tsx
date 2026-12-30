import React, { useState, useEffect } from 'react';
import { SerializedFilter } from '@maxal_studio/kratosjs';
import { ChevronDown, Filter, Trash2, X } from 'lucide-react';
import { PillButton } from '../ui/PillButton';
import { FilterPopup } from './FilterPopup';
import { useFilterDraft } from './filterDrafts';
import { translate } from '../../i18n/activeLocale';

interface QueryBuilderFilterProps {
	filter: SerializedFilter;
	value?: any[];
	onChange: (value: any[] | undefined) => void;
	/** Expand inline instead of a nested popover (for filters dropdown panel). */
	embedded?: boolean;
}

const INPUT_CLASS =
	'w-full h-9 px-2 text-sm rounded-md border bg-input text-fg border-input-border focus:outline-none focus:ring-2 focus:ring-ring';

const isList = (rule: any) => ['in', 'notIn', 'not_in'].includes(rule.data?.operator);
const isBetween = (rule: any) => ['between', 'notBetween'].includes(rule.data?.operator);
const needsValue = (rule: any) => !['isNull', 'is_null', 'isNotNull', 'is_not_null'].includes(rule.data?.operator);

/** The two values of a "between" rule: `[from, to]` (numbers) or `{ from, to }` (dates) */
const rangeOf = (value: any): [string, string] =>
	Array.isArray(value) ? [value[0] ?? '', value[1] ?? ''] : [value?.from || '', value?.to || ''];

/** Whether a rule says enough to filter by */
function isComplete(rule: any): boolean {
	if (!rule.type || !rule.data?.operator) return false;
	if (!needsValue(rule)) return true;
	const value = rule.data.settings?.value;
	if (isList(rule)) return Array.isArray(value) && value.length > 0;
	if (!isBetween(rule) || !['date', 'number'].includes(rule.dataType)) return value != null && value !== '';
	const range = rangeOf(value);
	return rule.dataType === 'date' ? range.every(Boolean) : range.some(end => end !== '');
}

/** One value, a list and a range have different shapes: a value fits only operators of its own */
const shapeOf = (rule: any) => (isBetween(rule) ? 'range' : isList(rule) ? 'list' : 'one');

/** The choices of a rule's field: `selectConstraint()` puts them on its list operators */
const choicesOf = (constraint: any): [string, string][] => {
	if (constraint?.dataType === 'boolean') {
		return [
			['true', translate('core:common.yes')],
			['false', translate('core:common.no')],
		];
	}
	return Object.entries(
		constraint?.operators?.find((operator: any) => operator.settings?.options)?.settings.options ?? {},
	);
};

interface RuleValueProps {
	rule: any;
	choices: [string, string][];
	onChange: (value: any) => void;
}

/** The value input(s) of a rule, by its data type and operator */
function RuleValue({ rule, choices, onChange }: RuleValueProps) {
	const type = ['date', 'number'].includes(rule.dataType) ? rule.dataType : 'text';
	const value = rule.data?.settings?.value;

	if (isBetween(rule) && type !== 'text') {
		const [from, to] = rangeOf(value);
		const change = (nextFrom: string, nextTo: string) =>
			onChange(type === 'date' ? { from: nextFrom, to: nextTo } : [nextFrom, nextTo]);
		return (
			<div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
				<input
					type={type}
					value={from}
					onChange={e => change(e.target.value, to)}
					aria-label={translate('core:filters.label_from')}
					placeholder={translate('core:filters.from')}
					className={INPUT_CLASS}
				/>
				<input
					type={type}
					value={to}
					onChange={e => change(from, e.target.value)}
					aria-label={translate('core:filters.label_to')}
					placeholder={translate('core:filters.to')}
					className={INPUT_CLASS}
				/>
			</div>
		);
	}

	const chosen: string[] = Array.isArray(value) ? value.map(String) : [];
	if (isList(rule) && choices.length > 0) {
		return (
			<div
				role="group"
				aria-label={translate('core:filters.rule_value')}
				className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-input-border bg-input p-2">
				{choices.map(([key, label]) => (
					<label key={key} className="flex cursor-pointer items-center gap-2 text-sm text-fg">
						<input
							type="checkbox"
							className="accent-accent"
							checked={chosen.includes(key)}
							onChange={e =>
								onChange(e.target.checked ? [...chosen, key] : chosen.filter(item => item !== key))
							}
						/>
						{label}
					</label>
				))}
			</div>
		);
	}
	if (isList(rule)) return <ListInput values={chosen} onChange={onChange} />;
	if (choices.length > 0 && !isBetween(rule)) {
		return (
			<RuleSelect
				aria-label={translate('core:filters.rule_value')}
				value={value ?? ''}
				onChange={e => onChange(e.target.value)}>
				<option value="">{translate('core:filters.value')}</option>
				{choices.map(([key, label]) => (
					<option key={key} value={key}>
						{label}
					</option>
				))}
			</RuleSelect>
		);
	}

	return (
		<input
			type={type}
			value={value ?? ''}
			onChange={e => onChange(e.target.value)}
			aria-label={translate('core:filters.rule_value')}
			placeholder={translate('core:filters.value')}
			className={INPUT_CLASS}
		/>
	);
}

/** Several values as text, separated by commas */
function ListInput({ values, onChange }: { values: string[]; onChange: (value: string[]) => void }) {
	const [text, setText] = useState(values.join(', '));
	const valuesOf = (list: string) =>
		list
			.split(',')
			.map(item => item.trim())
			.filter(Boolean);
	// The rule before was removed: this input shows another one now
	const shown = valuesOf(text).join() === values.join() ? text : values.join(', ');
	return (
		<input
			type="text"
			value={shown}
			onChange={e => {
				setText(e.target.value);
				onChange(valuesOf(e.target.value));
			}}
			aria-label={translate('core:filters.rule_value')}
			placeholder={translate('core:filters.values')}
			className={INPUT_CLASS}
		/>
	);
}

/** A select of a rule with its arrow */
function RuleSelect({ children, ...rest }: React.SelectHTMLAttributes<HTMLSelectElement>) {
	return (
		<div className="relative">
			<select {...rest} className={`${INPUT_CLASS} pr-8 appearance-none`}>
				{children}
			</select>
			<ChevronDown className="absolute right-2 top-1/2 -translate-y-1/2 w-3 h-3 text-fg-secondary pointer-events-none" />
		</div>
	);
}

export function QueryBuilderFilterComponent({ filter, value, onChange, embedded = false }: QueryBuilderFilterProps) {
	const [isOpen, setIsOpen] = useState(false);
	const [localRules, setLocalRules] = useState<any[]>(value || []);
	const appliedRules = value || [];

	// Sync local rules when value prop changes (e.g., when defaults are applied)
	// Only sync when dropdown is closed to avoid interrupting user edits
	useEffect(() => {
		if (!isOpen) {
			setLocalRules(value || []);
		}
	}, [value, isOpen]);

	const addRule = () => {
		const firstConstraint = filter.constraints?.[0];
		const newRule = {
			type: firstConstraint?.name || '',
			dataType: firstConstraint?.dataType || 'text',
			data: {
				operator: firstConstraint?.operators?.[0]?.name || '',
				settings: {
					field: firstConstraint?.name || '',
					value: '',
				},
			},
		};
		setLocalRules([...localRules, newRule]);
	};

	const updateRule = (index: number, updates: any) => {
		const newRules = localRules.map((rule, i) => (i === index ? { ...rule, ...updates } : rule));
		setLocalRules(newRules);
	};

	const removeRule = (index: number) => {
		setLocalRules(localRules.filter((_, i) => i !== index));
	};

	const clearAll = () => {
		setLocalRules([]);
		onChange(undefined);
		setIsOpen(false);
	};

	const applyChanges = () => {
		onChange(localRules.length > 0 ? localRules : undefined);
		setIsOpen(false);
	};

	const applyDraft = () => {
		const rules = localRules.filter(rule => appliedRules.includes(rule) || isComplete(rule));
		if (JSON.stringify(rules) !== JSON.stringify(appliedRules)) onChange(rules.length > 0 ? rules : undefined);
		setIsOpen(false);
	};
	useFilterDraft(isOpen && embedded, applyDraft);

	const handleToggle = () => {
		if (isOpen) return applyDraft();
		setLocalRules(appliedRules);
		setIsOpen(true);
	};

	const getConstraint = (name: string) => {
		return filter.constraints?.find(c => c.name === name);
	};

	return (
		<FilterPopup
			label={filter.label || translate('core:filters.advanced_search')}
			text={
				appliedRules.length > 0
					? translate('core:filters.rules_active', { count: appliedRules.length })
					: translate('core:filters.add_rules')
			}
			count={appliedRules.length}
			isOpen={isOpen}
			onToggle={handleToggle}
			onClose={() => setIsOpen(false)}
			embedded={embedded}
			popupClassName="absolute left-0 right-0 top-full mt-2 max-h-[500px]">
			<div className="flex items-center justify-between p-4 border-b border-border shrink-0">
				<h3 className="text-sm font-semibold text-fg">{translate('core:filters.query_builder')}</h3>
				<button
					onClick={() => setIsOpen(false)}
					type="button"
					aria-label={translate('core:common.close')}
					title={translate('core:common.close')}
					className="p-1 rounded-md text-fg-secondary hover:text-fg hover:bg-hover">
					<X className="w-5 h-5" />
				</button>
			</div>

			<div className="p-4 space-y-3 overflow-y-auto flex-1">
				{localRules.map((rule, index) => {
					const number = index + 1;
					return (
						<div
							key={index}
							role="group"
							aria-label={translate('core:filters.rule_number', { number })}
							className="p-3 rounded-lg border border-border bg-muted space-y-3">
							<div className="flex items-center justify-between">
								<span className="text-xs font-medium text-fg-secondary uppercase tracking-wide">
									{translate('core:filters.rule_number', { number })}
								</span>
								<button
									onClick={() => removeRule(index)}
									type="button"
									aria-label={translate('core:filters.remove_rule', { number })}
									title={translate('core:filters.remove_rule', { number })}
									className="p-1 text-danger-text hover:bg-danger-soft rounded">
									<Trash2 className="w-4 h-4" />
								</button>
							</div>

							{/* Responsive grid - stack on mobile */}
							<div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
								<RuleSelect
									aria-label={translate('core:filters.rule_field')}
									value={rule.type}
									onChange={e => {
										const newConstraint = getConstraint(e.target.value);
										updateRule(index, {
											type: e.target.value,
											dataType: newConstraint?.dataType || 'text',
											data: {
												...rule.data,
												operator: newConstraint?.operators?.[0]?.name || '',
												// (a value of the field before may not fit)
												settings: { field: e.target.value, value: '' },
											},
										});
									}}>
									{filter.constraints?.map(c => (
										<option key={c.name} value={c.name}>
											{c.label || c.name}
										</option>
									))}
								</RuleSelect>
								<RuleSelect
									aria-label={translate('core:filters.rule_operator')}
									value={rule.data?.operator || ''}
									onChange={e => {
										const next = { ...rule, data: { ...rule.data, operator: e.target.value } };
										if (shapeOf(next) !== shapeOf(rule)) {
											next.data.settings = { ...rule.data.settings, value: '' };
										}
										updateRule(index, next);
									}}>
									{(getConstraint(rule.type)?.operators || []).map((op: any) => (
										<option key={op.name} value={op.name}>
											{op.label || op.name}
										</option>
									))}
								</RuleSelect>
							</div>

							{needsValue(rule) && (
								<RuleValue
									key={`${rule.type}-${shapeOf(rule)}`}
									rule={rule}
									choices={choicesOf(getConstraint(rule.type))}
									onChange={value =>
										updateRule(index, {
											data: { ...rule.data, settings: { ...rule.data.settings, value } },
										})
									}
								/>
							)}
						</div>
					);
				})}

				{localRules.length === 0 && (
					<div className="text-center py-8 text-fg-secondary">
						<Filter className="w-12 h-12 mx-auto mb-3 opacity-50" strokeWidth={1.5} />
						<p className="text-sm mb-1">{translate('core:filters.no_rules')}</p>
						<p className="text-xs">{translate('core:filters.add_rule_hint')}</p>
					</div>
				)}

				<PillButton
					type="button"
					onClick={addRule}
					className="w-full border-dashed border-accent/40 bg-transparent text-accent-text hover:bg-accent-soft">
					+ {translate('core:filters.add_rule')}
				</PillButton>
			</div>

			<div className="flex items-center justify-between p-4 border-t border-border shrink-0">
				<button
					onClick={clearAll}
					type="button"
					className="text-sm font-medium text-fg-secondary hover:text-fg"
					disabled={localRules.length === 0}>
					{translate('core:common.clear_all')}
				</button>
				<div className="flex gap-2">
					<PillButton type="button" onClick={() => setIsOpen(false)}>
						{translate('core:common.cancel')}
					</PillButton>
					<PillButton type="button" variant="primary" onClick={applyChanges}>
						{translate('core:common.apply')}
					</PillButton>
				</div>
			</div>
		</FilterPopup>
	);
}

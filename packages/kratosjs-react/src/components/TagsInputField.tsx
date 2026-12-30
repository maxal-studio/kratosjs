import React, { useEffect, useId, useRef, useState, KeyboardEvent } from 'react';
import { useController, useFormContext } from 'react-hook-form';
import { FieldProps, RHFValidationRules } from '../types';
import { useEscape } from '../hooks/useEscape';
import { useFormReset, usePendingInput } from '../hooks/useFormInput';
import { useFieldA11y } from '../hooks/useFieldA11y';
import { reachableIn, useFocusTrap } from '../hooks/useFocusTrap';
import { useValidation } from '../hooks/useValidation';
import { FieldMessages } from './utils/FieldMessages';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { cn } from '../utils/classNames';
import { X, GripVertical, List } from 'lucide-react';
import { translate } from '../i18n/activeLocale';
import { SafeHtml } from './utils/SafeHtml';

/** View mode: trigger + popup when showInPopup is true */
function TagsViewPopup({ tags, renderHtml }: { tags: any[]; renderHtml: boolean }) {
	const [open, setOpen] = useState(false);
	const label = translate('core:tags.count', { count: tags.length });
	const popup = useRef<HTMLDivElement>(null);
	useEscape(open, () => setOpen(false));
	useFocusTrap(popup, open);

	return (
		<>
			<button
				type="button"
				onClick={() => setOpen(true)}
				className={cn(
					'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium',
					'bg-accent-soft text-fg',
					'hover:opacity-90 transition-opacity',
				)}>
				<List className="w-4 h-4 shrink-0" />
				{label}
			</button>

			{open && (
				<>
					<div className="fixed inset-0 z-40 bg-base opacity-80" aria-hidden onClick={() => setOpen(false)} />
					<div
						ref={popup}
						tabIndex={-1}
						role="dialog"
						aria-modal="true"
						aria-label={translate('core:tags.label')}
						className={cn(
							'fixed left-1/2 top-1/2 z-50 w-[min(90vw,28rem)] max-h-[70vh] -translate-x-1/2 -translate-y-1/2',
							'bg-surface rounded-xl shadow-xl border border-border',
							'flex flex-col overflow-hidden focus:outline-none',
						)}>
						<div className="flex items-center justify-between px-4 py-3 border-b border-border shrink-0">
							<span className="text-sm font-medium text-fg">{label}</span>
							<button
								type="button"
								onClick={() => setOpen(false)}
								className="p-1 rounded-lg text-fg-secondary hover:bg-hover transition-colors"
								aria-label={translate('core:modal.close')}>
								<X className="w-5 h-5" />
							</button>
						</div>
						<div className="p-4 overflow-y-auto flex flex-wrap gap-2">
							{tags.map((tag: any, index: number) => (
								<span
									key={index}
									className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-accent-soft text-fg">
									{renderHtml ? (
										<SafeHtml as="span" className="kratosjshtml-content" html={String(tag)} />
									) : (
										String(tag)
									)}
								</span>
							))}
						</div>
					</div>
				</>
			)}
		</>
	);
}

/**
 * TagsInput field component
 * Renders a tags input for managing arrays of simple values
 */
export function TagsInputField(props: FieldProps) {
	const {
		name,
		label,
		placeholder,
		mode,
		value,
		separator = ',',
		suggestions = [],
		minItems,
		maxItems,
		addable = true,
		deletable = true,
		reorderable = true,
		showInPopup = false,
	} = props;

	// Determine if field should be treated as required (for minItems fallback)
	let isRequired = props.required === true;
	const validationRules = (props.validation as { rules?: Array<string | { rule?: string }> } | undefined)?.rules;
	if (validationRules && Array.isArray(validationRules)) {
		if (
			validationRules.some(
				rule => rule === 'required' || (typeof rule === 'object' && (rule as any).rule === 'required'),
			)
		) {
			isRequired = true;
		}
	}

	// Effective minItems: honor explicit minItems, otherwise infer from required
	const effectiveMinItems = minItems !== undefined ? minItems : isRequired ? 1 : undefined;

	const [inputValue, setInputValue] = useState('');
	const [showSuggestions, setShowSuggestions] = useState(false);
	const [activeSuggestion, setActiveSuggestion] = useState(-1);
	const [moved, setMoved] = useState('');
	const [draggedIndex, setDraggedIndex] = useState<number | null>(null);
	const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

	// View mode: render as comma-separated list or badges (or popup when showInPopup)
	if (mode === 'view') {
		const tags = Array.isArray(value) ? value : [];
		if (tags.length === 0) {
			return <ViewFieldWrapper label={label}>-</ViewFieldWrapper>;
		}

		const renderHtml = props.renderHtml === true;

		if (showInPopup) {
			return (
				<ViewFieldWrapper label={label}>
					<TagsViewPopup tags={tags} renderHtml={renderHtml} />
				</ViewFieldWrapper>
			);
		}

		return (
			<ViewFieldWrapper label={label}>
				<div className="flex flex-wrap gap-2">
					{tags.map((tag: any, index: number) => (
						<span
							key={index}
							className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-accent-soft text-accent-text">
							{renderHtml ? (
								<SafeHtml as="span" className="kratosjshtml-content" html={String(tag)} />
							) : (
								String(tag)
							)}
						</span>
					))}
				</div>
			</ViewFieldWrapper>
		);
	}

	const { control, trigger } = useFormContext();
	const locked = Boolean(props.disabled || props.readOnly);
	const validation = useValidation(props.validation?.rules || [], props.operation, props.name, props.label);
	const ids = useId();
	const groupRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const hasSuggestions = suggestions.length > 0;
	/** The typed text, as the rules see it */
	const typedText = useRef('');

	// Additional validation for minItems/maxItems
	const tagsValidation: RHFValidationRules = React.useMemo(() => {
		const rules: RHFValidationRules = { ...validation, validate: { ...validation.validate } };
		const lengthOf = (value: any) => (Array.isArray(value) ? value.length : 0);

		if (effectiveMinItems && effectiveMinItems > 0) {
			rules.validate!.minItems = value =>
				lengthOf(value) >= effectiveMinItems || translate('core:tags.min_items', { min: effectiveMinItems });
		}

		if (maxItems && maxItems > 0) {
			rules.validate!.maxItems = value =>
				lengthOf(value) <= maxItems || translate('core:tags.max_items', { max: maxItems });
		}

		// Text that was not added would be lost without a word
		rules.validate!.notAdded = () =>
			!typedText.current.trim() || translate('core:tags.not_added', { text: typedText.current.trim() });

		return rules;
	}, [validation, effectiveMinItems, maxItems]);

	const {
		field,
		fieldState: { error },
	} = useController({ name, control, rules: tagsValidation });
	const { onChange } = field;
	const tags: string[] = Array.isArray(field.value) ? field.value : [];
	const hasError = !!error;
	const a11y = useFieldA11y(name, {
		error,
		required: validation.required,
		disabled: locked,
		described: props.helperText || props.hint,
	});

	const canAdd = addable && !locked && (maxItems === undefined || tags.length < maxItems);
	const canRemove = deletable && !locked && (!effectiveMinItems || tags.length > effectiveMinItems);
	const canReorder = reorderable && !locked && tags.length > 1;

	const filteredSuggestions = suggestions.filter(
		s => s.toLowerCase().includes(inputValue.trim().toLowerCase()) && !tags.includes(s),
	);
	const isListOpen = showSuggestions && canAdd && filteredSuggestions.length > 0;
	const closeSuggestions = () => {
		setShowSuggestions(false);
		setActiveSuggestion(-1);
	};
	useEscape(isListOpen, closeSuggestions);
	useEffect(() => {
		groupRef.current?.querySelector('[data-active]')?.scrollIntoView?.({ block: 'nearest' });
	}, [activeSuggestion]);

	const focus = () => (inputRef.current ?? reachableIn(groupRef.current)[0])?.focus();
	useEffect(() => field.ref({ focus }), [field.ref]);

	// A moved tag keeps the focus
	const focusTag = useRef<number | null>(null);
	useEffect(() => {
		if (focusTag.current === null) return;
		groupRef.current?.querySelector<HTMLElement>(`[data-grip="${focusTag.current}"]`)?.focus();
		focusTag.current = null;
	});

	const setText = (text: string) => {
		typedText.current = text;
		setInputValue(text);
	};

	usePendingInput(name, inputValue.trim() || undefined);
	useFormReset(() => setText(''));

	const addTags = (texts: string[]) => {
		const next = [...tags];
		for (const text of texts) {
			const tag = text.trim();
			if (tag && !next.includes(tag) && (!maxItems || next.length < maxItems)) next.push(tag);
		}
		setText('');
		setActiveSuggestion(-1);
		if (next.length > tags.length) onChange(next);
		else if (error) void trigger(name);
	};
	// (without a separator only Enter adds a tag)
	const split = (text: string) => (separator ? text.split(separator) : [text]);
	const addText = (text: string) => addTags(split(text));

	const removeTag = (index: number) => {
		if (!canRemove) return;
		onChange(tags.filter((_, i) => i !== index));
		focus();
	};

	const moveTag = (from: number, to: number) => {
		if (!canReorder || to < 0 || to >= tags.length || from === to) return;
		const newTags = [...tags];
		newTags.splice(to, 0, ...newTags.splice(from, 1));
		onChange(newTags);
		setMoved(translate('core:tags.moved', { tag: tags[from], position: to + 1, count: tags.length }));
	};

	const handleDragStart = (e: React.DragEvent<HTMLSpanElement>, index: number) => {
		if (!canReorder) return;
		setDraggedIndex(index);
		e.dataTransfer.effectAllowed = 'move';
	};

	const handleDragOver = (e: React.DragEvent<HTMLSpanElement>, index: number) => {
		if (!canReorder || draggedIndex === null) return;
		e.preventDefault();
		e.dataTransfer.dropEffect = 'move';
		setDragOverIndex(index);
	};

	const handleDragEnd = () => {
		setDraggedIndex(null);
		setDragOverIndex(null);
	};

	const handleDrop = (e: React.DragEvent<HTMLSpanElement>, dropIndex: number) => {
		if (!canReorder || draggedIndex === null) return;
		e.preventDefault();
		moveTag(draggedIndex, dropIndex);
		handleDragEnd();
	};

	const handleGripKeyDown = (e: KeyboardEvent, index: number) => {
		const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
		if (!step) return;
		e.preventDefault();
		if (index + step < 0 || index + step >= tags.length) return;
		focusTag.current = index + step;
		moveTag(index, index + step);
	};

	const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		// An input method uses these keys itself
		if (e.nativeEvent.isComposing) return;
		if (hasSuggestions && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
			e.preventDefault();
			setShowSuggestions(true);
			const count = filteredSuggestions.length;
			if (count === 0) return;
			const step = e.key === 'ArrowDown' ? 1 : -1;
			setActiveSuggestion(
				activeSuggestion < 0 && step < 0 ? count - 1 : (activeSuggestion + step + count) % count,
			);
		} else if (e.key === 'Enter' && isListOpen && filteredSuggestions[activeSuggestion]) {
			e.preventDefault();
			addTags([filteredSuggestions[activeSuggestion]]);
		} else if (e.key === 'Enter' || e.key === separator) {
			e.preventDefault();
			addText(inputValue);
		} else if (e.key === 'Backspace' && !inputValue && tags.length > 0) {
			// Remove last tag when backspace on empty input
			removeTag(tags.length - 1);
		}
	};

	const handleBlur = () => {
		closeSuggestions();
		const text = inputValue.trim();
		if (!text) return;
		if (!hasSuggestions) return addText(text);
		// With suggestions the text is often only a search for one: it is no tag unless it names one,
		// and stays there with a message
		const named = suggestions.find(s => s.toLowerCase() === text.toLowerCase());
		if (named) addTags([named]);
		else void trigger(name);
	};

	return (
		<div className="mb-4">
			{label && (
				<label {...a11y.label} className="block text-sm font-medium text-fg-secondary mb-1">
					{label}
					{validation.required && (
						<span className="text-danger-text ml-1" aria-hidden="true">
							*
						</span>
					)}
				</label>
			)}

			<div
				ref={groupRef}
				{...a11y.group}
				id={canAdd ? undefined : a11y.group.id}
				aria-labelledby={label ? a11y.label.id : undefined}
				className={cn(
					'relative w-full min-h-[42px] px-3 py-2 border rounded-lg shadow-sm',
					'k-input',
					'focus-within:outline-none focus-within:ring-2',
					'transition duration-150 ease-in-out',
					hasError ? 'border-danger focus-within:ring-danger' : 'focus-within:ring-ring',
					locked && 'opacity-60 cursor-not-allowed bg-muted',
				)}>
				<div className="flex flex-wrap gap-2 items-center">
					{/* Tags */}
					{tags.map((tag, index) => (
						<span
							key={index}
							draggable={canReorder}
							onDragStart={e => handleDragStart(e, index)}
							onDragOver={e => handleDragOver(e, index)}
							onDragLeave={() => setDragOverIndex(null)}
							onDrop={e => handleDrop(e, index)}
							onDragEnd={handleDragEnd}
							className={cn(
								'inline-flex items-center gap-1 px-1 py-0.5 rounded-md text-sm font-medium bg-accent-soft text-accent-text',
								'transition-all duration-150',
								canReorder && 'cursor-move hover:bg-accent/20',
								draggedIndex === index && 'opacity-50',
								dragOverIndex === index && draggedIndex !== index && 'scale-105 ring-2 ring-ring',
							)}>
							{canReorder && (
								<button
									type="button"
									data-grip={index}
									onKeyDown={e => handleGripKeyDown(e, index)}
									aria-label={translate('core:tags.reorder', { tag })}
									title={translate('core:tags.reorder_hint')}
									className="inline-flex h-6 w-6 cursor-move items-center justify-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
									<GripVertical className="w-3 h-3" aria-hidden="true" />
								</button>
							)}
							<span className="px-1">{String(tag)}</span>
							{canRemove && (
								<button
									type="button"
									onClick={() => removeTag(index)}
									className="inline-flex h-6 w-6 items-center justify-center rounded-full hover:bg-accent/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									aria-label={translate('core:common.remove_item', { label: tag })}>
									<X className="w-3 h-3" aria-hidden="true" />
								</button>
							)}
						</span>
					))}

					{/* Input */}
					{canAdd && (
						<input
							ref={inputRef}
							{...a11y.control}
							type="text"
							aria-label={label ? undefined : placeholder || translate('core:tags.label')}
							{...(hasSuggestions && {
								role: 'combobox',
								'aria-autocomplete': 'list',
								'aria-expanded': isListOpen,
								'aria-controls': isListOpen ? `${ids}list` : undefined,
								'aria-activedescendant':
									isListOpen && activeSuggestion >= 0 ? `${ids}${activeSuggestion}` : undefined,
							})}
							autoComplete="off"
							value={inputValue}
							onChange={e => {
								const text = e.target.value;
								// Pasted, or typed where a keyboard does not name its keys
								if (separator && text.includes(separator)) return addText(text);
								setText(text);
								setActiveSuggestion(-1);
								setShowSuggestions(true);
								if (error) void trigger(name);
							}}
							onPaste={e => {
								// (the input would join the lines)
								const lines = e.clipboardData.getData('text').split(/[\r\n]+/);
								if (lines.length < 2) return;
								e.preventDefault();
								const { selectionStart, selectionEnd } = e.currentTarget;
								lines[0] = inputValue.slice(0, selectionStart ?? undefined) + lines[0];
								lines[lines.length - 1] += inputValue.slice(selectionEnd ?? inputValue.length);
								addTags(lines.flatMap(split));
							}}
							onKeyDown={handleKeyDown}
							onBlur={handleBlur}
							onClick={() => setShowSuggestions(true)}
							placeholder={
								tags.length === 0
									? placeholder || translate('core:tags.placeholder', { separator })
									: ''
							}
							className="flex-1 min-w-[120px] outline-none bg-transparent"
						/>
					)}
				</div>

				{/* Suggestions Dropdown */}
				{isListOpen && (
					<div
						id={`${ids}list`}
						role="listbox"
						aria-label={translate('core:tags.suggestions')}
						// The focus stays in the input
						onMouseDown={e => e.preventDefault()}
						className="absolute left-0 top-full z-10 mt-1 w-full bg-raised border border-border rounded-lg shadow-lg max-h-48 overflow-y-auto">
						{filteredSuggestions.map((suggestion, index) => (
							<div
								key={suggestion}
								id={`${ids}${index}`}
								role="option"
								aria-selected={index === activeSuggestion}
								data-active={index === activeSuggestion || undefined}
								onClick={() => {
									addTags([suggestion]);
									closeSuggestions();
								}}
								className={cn(
									'cursor-pointer px-3 py-2 text-sm text-fg transition-colors hover:bg-hover',
									index === activeSuggestion && 'ring-2 ring-inset ring-ring',
								)}>
								{suggestion}
							</div>
						))}
					</div>
				)}
			</div>
			<div role="status" className="sr-only">
				{moved}
			</div>

			<FieldMessages {...props} {...a11y.messages} error={error} />

			{/* Min/Max Info */}
			{(effectiveMinItems !== undefined || maxItems !== undefined) && (
				<p className="mt-1 text-xs text-fg-muted">
					{[
						effectiveMinItems !== undefined && translate('core:tags.minimum', { min: effectiveMinItems }),
						maxItems !== undefined && translate('core:tags.maximum', { max: maxItems }),
					]
						.filter(Boolean)
						.join(' • ')}
				</p>
			)}
		</div>
	);
}

import React, { useState, useRef, useEffect, useId, KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useFormContext, useWatch } from 'react-hook-form';
import { getFieldError } from '../utils/fieldErrors';
import { FieldIdPrefixContext } from '../hooks/useFieldId';
import { useFieldA11y } from '../hooks/useFieldA11y';
import { openLayers, useEscape } from '../hooks/useEscape';
import { FieldProps } from '../types';
import { useValidation } from '../hooks/useValidation';
import { cn } from '../utils/classNames';
import { FieldMessages } from './utils/FieldMessages';
import { Icon } from './utils/Icon';
import { ResourceFormModal } from './modals/ResourceFormModal';
import { executeSerializedFunction } from '../runtime/serializedFunctions';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { formatSelectLabel } from '../utils/formatValue';
import { authenticatedFetch } from '../api/authenticatedFetch';
import { translate } from '../i18n/activeLocale';

const recordId = (record: any): string => String(record?.__key ?? record?._id ?? record?.id);

/**
 * Load related records by primary key in ONE list request (not one GET per id).
 * The server always accepts a primary-key filter on `/:resource/list`.
 */
async function fetchRecordsByIds(
	apiBaseUrl: string,
	resourceSlug: string,
	ids: string[],
	signal?: AbortSignal,
): Promise<Record<string, any>> {
	const response = await authenticatedFetch(
		`${apiBaseUrl}/${resourceSlug}/list`,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ filters: { id: ids }, perPage: ids.length }),
			signal,
		},
		apiBaseUrl,
	);
	if (!response.ok) throw new Error(`Failed to fetch related records: ${response.status}`);
	const result = await response.json();
	const byId: Record<string, any> = {};
	for (const record of result.data || []) byId[recordId(record)] = record;
	return byId;
}

const stopPropagation = (event: React.SyntheticEvent) => event.stopPropagation();

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

/**
 * Component for rendering SelectField in view mode with relationship data fetching
 */
function SelectFieldViewMode({
	value,
	isMultiple,
	relationship,
	label,
	optionLabelFormatter,
	apiBaseUrl,
}: {
	value: any;
	isMultiple: boolean;
	relationship: NonNullable<FieldProps['relationship']>;
	label?: string;
	optionLabelFormatter?: any;
	apiBaseUrl?: string;
}) {
	const [displayValue, setDisplayValue] = useState<string>('-');
	const [isLoading, setIsLoading] = useState(false);

	useEffect(() => {
		const fetchRelationshipData = async () => {
			if (!value || (isMultiple && (!Array.isArray(value) || value.length === 0))) {
				setDisplayValue('-');
				return;
			}

			// Extract IDs from value
			const valueIds = isMultiple
				? (Array.isArray(value) ? value : []).map((v: any) => {
						if (typeof v === 'object' && v !== null) {
							return v._id || v.id || String(v);
						}
						return String(v);
					})
				: typeof value === 'object' && value !== null
					? [value._id || value.id || String(value)]
					: [String(value)];

			if (valueIds.length === 0) {
				setDisplayValue('-');
				return;
			}

			// If all values are already objects with titleAttribute, use them directly
			if (isMultiple && Array.isArray(value)) {
				const allHaveTitle = value.every(
					(v: any) => typeof v === 'object' && v !== null && v[relationship.titleAttribute],
				);
				if (allHaveTitle) {
					const formatted = value
						.map((v: any) => {
							const title = v[relationship.titleAttribute] || String(v);
							if (optionLabelFormatter) {
								const formattedTitle = executeSerializedFunction(
									optionLabelFormatter,
									v._id || v.id || String(v),
									v,
								);
								return formattedTitle !== null && formattedTitle !== undefined
									? String(formattedTitle)
									: title;
							}
							return title;
						})
						.join(', ');
					setDisplayValue(formatted);
					return;
				}
			} else if (
				!isMultiple &&
				typeof value === 'object' &&
				value !== null &&
				value[relationship.titleAttribute]
			) {
				const title = value[relationship.titleAttribute];
				if (optionLabelFormatter) {
					const formattedTitle = executeSerializedFunction(
						optionLabelFormatter,
						value._id || value.id || String(value),
						value,
					);
					setDisplayValue(
						formattedTitle !== null && formattedTitle !== undefined ? String(formattedTitle) : title,
					);
				} else {
					setDisplayValue(title);
				}
				return;
			}

			// Need to fetch records
			setIsLoading(true);
			try {
				const resourceSlug = relationship.resource || relationship.name;
				const records = await fetchRecordsByIds(apiBaseUrl, resourceSlug, valueIds, controller.signal);
				const validResults = valueIds.filter(id => records[id]).map(id => ({ id, record: records[id] }));

				if (validResults.length === 0) {
					setDisplayValue(valueIds.join(', '));
					return;
				}

				// Format the display value
				const formatted = validResults
					.map(({ id, record }) => {
						const title = record[relationship.titleAttribute] || id;
						if (optionLabelFormatter) {
							const formattedTitle = executeSerializedFunction(optionLabelFormatter, id, record);
							return formattedTitle !== null && formattedTitle !== undefined
								? String(formattedTitle)
								: title;
						}
						return title;
					})
					.join(', ');

				setDisplayValue(formatted);
			} catch (error) {
				if (isAbort(error)) return;
				console.error('Error fetching relationship data:', error);
				// Fallback to showing IDs
				setDisplayValue(valueIds.join(', '));
			} finally {
				if (!controller.signal.aborted) setIsLoading(false);
			}
		};

		const controller = new AbortController();
		fetchRelationshipData();
		return () => controller.abort();
	}, [value, isMultiple, relationship, optionLabelFormatter, apiBaseUrl]);

	if (isLoading) {
		return (
			<ViewFieldWrapper label={label}>
				<span className="text-fg-secondary">{translate('core:select.loading')}</span>
			</ViewFieldWrapper>
		);
	}

	return (
		<ViewFieldWrapper label={label}>
			<span>{displayValue || '-'}</span>
		</ViewFieldWrapper>
	);
}

/**
 * Select field component
 * Renders single or multi-select dropdowns with optional creatable functionality
 * Supports relationship-based data fetching from API
 */
export function SelectField(props: FieldProps) {
	// View mode: render formatted display
	if (props.mode === 'view') {
		const value = props.value;
		const isMultiple = props.isMultiple || props.multiple;
		const hasRelationship = !!props.relationship;

		// For relationship-based selects, we need to fetch the related records if value is just an ID
		if (hasRelationship && props.relationship) {
			// Use a component that fetches relationship data
			return (
				<SelectFieldViewMode
					value={value}
					isMultiple={isMultiple}
					relationship={props.relationship}
					label={props.label}
					optionLabelFormatter={props.optionLabelFormatter}
					apiBaseUrl={(props as any).apiBaseUrl}
				/>
			);
		}

		// For non-relationship selects, use static options
		const displayValue = formatSelectLabel(value, props.options, isMultiple);
		return <ViewFieldWrapper label={props.label}>{displayValue}</ViewFieldWrapper>;
	}

	const {
		register,
		setValue,
		control,
		formState: { errors },
	} = useFormContext();

	const validation = useValidation(props.validation?.rules || [], props.operation, props.name, props.label);
	const error = getFieldError(errors, props.name);
	const hasError = !!error;
	const locked = props.disabled || props.readOnly;
	const isMultiple = props.isMultiple || props.multiple;
	const isCreatable = props.creatable;
	const a11y = useFieldA11y(props.name, {
		error,
		required: validation.required,
		described: props.helperText || props.hint,
	});
	const isNative = props.native;
	const hasRelationship = !!props.relationship;

	// Watch current value for multi-select - let the form handle defaults
	const rawValue = useWatch({ control, name: props.name });

	// Normalize value: if it's an object (from edit mode), extract the ID
	const normalizeValue = (value: any): string | string[] | '' => {
		if (!value) return isMultiple ? [] : '';

		if (isMultiple) {
			if (!Array.isArray(value)) return [];
			return value.map((v: any) => {
				if (typeof v === 'object' && v !== null) {
					return v._id || v.id || String(v);
				}
				return String(v);
			});
		} else {
			if (typeof value === 'object' && value !== null) {
				return value._id || value.id || String(value);
			}
			return String(value);
		}
	};

	const currentValue = normalizeValue(rawValue) || (isMultiple ? [] : '');

	// Update form value if it was an object (normalize it to ID)
	useEffect(() => {
		if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
			const normalized = normalizeValue(rawValue);
			if (normalized !== rawValue) {
				setValue(props.name, normalized, { shouldValidate: false });
			}
		} else if (rawValue && Array.isArray(rawValue) && rawValue.some((v: any) => typeof v === 'object')) {
			const normalized = normalizeValue(rawValue);
			setValue(props.name, normalized, { shouldValidate: false });
		}
	}, [rawValue, props.name, setValue]);

	const [isOpen, setIsOpen] = useState(false);
	const [searchTerm, setSearchTerm] = useState('');
	const [activeIndex, setActiveIndex] = useState(-1);
	const [loadError, setLoadError] = useState(false);
	const [reloads, setReloads] = useState(0);
	const [relationshipOptions, setRelationshipOptions] = useState<Record<string, string>>({});
	const [relationshipRecords, setRelationshipRecords] = useState<Record<string, any>>({});
	// Track which records were individually fetched (for edit mode) - these should be formatted
	const [individuallyFetchedIds, setIndividuallyFetchedIds] = useState<Set<string>>(new Set());
	// Cache formatted labels for individually fetched records to prevent re-rendering
	const [formattedLabels, setFormattedLabels] = useState<Record<string, string>>({});
	const [isLoadingRelationship, setIsLoadingRelationship] = useState(false);
	const [showCreateModal, setShowCreateModal] = useState(false);
	// Above every open drawer, so that closing it asks only about its own unsaved input
	const [createDepth, setCreateDepth] = useState(1);
	const dropdownRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const isQuietFocus = useRef(false);
	const ids = useId();

	const closeList = () => {
		setIsOpen(false);
		setSearchTerm('');
		setActiveIndex(-1);
	};
	useEscape(isOpen, closeList);
	useEffect(() => {
		listRef.current?.querySelector('[data-active]')?.scrollIntoView?.({ block: 'nearest' });
	}, [activeIndex]);

	// Format option label using custom formatter if provided
	const formatOptionLabel = (value: string, label: string, record?: any): string => {
		if (props.optionLabelFormatter && record) {
			const result = executeSerializedFunction(props.optionLabelFormatter, value, record);
			return result !== null && result !== undefined ? String(result) : label;
		}
		return label;
	};

	const relationshipSlug = props.relationship ? props.relationship.resource || props.relationship.name : undefined;
	const titleAttribute = props.relationship?.titleAttribute;
	const apiBaseUrl: string = (props as any).apiBaseUrl;

	// Selected ids as a stable string key: `currentValue` is a fresh array on every
	// render, so depending on it directly re-ran the fetch effects in a loop.
	const selectedIds: string[] = isMultiple
		? Array.isArray(currentValue)
			? currentValue
			: []
		: currentValue
			? [currentValue as string]
			: [];
	const selectedKey = JSON.stringify(selectedIds);
	const selectedIdsRef = useRef(selectedIds);
	selectedIdsRef.current = selectedIds;
	const individuallyFetchedRef = useRef(individuallyFetchedIds);
	individuallyFetchedRef.current = individuallyFetchedIds;

	// Load options when the component mounts or the search term changes (debounced while
	// typing); a newer search aborts the request still in flight.
	useEffect(() => {
		if (!hasRelationship || !relationshipSlug || !titleAttribute) return;
		const controller = new AbortController();
		// (from here on: the options shown are not those of the new search)
		setIsLoadingRelationship(true);
		setLoadError(false);

		const fetchRelationshipData = async () => {
			try {
				const body: any = { perPage: 50 };
				if (searchTerm) {
					body.search = searchTerm;
				}

				const response = await authenticatedFetch(
					`${apiBaseUrl}/${relationshipSlug}/list`,
					{
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify(body),
						signal: controller.signal,
					},
					apiBaseUrl,
				);

				if (!response.ok) {
					throw new Error(`Failed to fetch relationship data: ${response.status}`);
				}

				const result = await response.json();
				const data = result.data || [];

				const options: Record<string, string> = {};
				const records: Record<string, any> = {};
				data.forEach((item: any) => {
					const id = recordId(item);
					options[id] = item[titleAttribute] || id;
					records[id] = item;
				});

				// Replace with API results so the list reflects current search; preserve labels for selected value(s) so chips still display
				const valueIds = selectedIdsRef.current;
				setRelationshipOptions(prev => {
					const next = { ...options };
					valueIds.forEach((id: string) => {
						if (prev[id]) next[id] = prev[id];
					});
					return next;
				});

				// Replace records with API results; preserve individually fetched ones so formatted labels are kept
				setRelationshipRecords(prev => {
					const next = { ...records };
					valueIds.forEach((id: string) => {
						if (individuallyFetchedRef.current.has(id) && prev[id]) next[id] = prev[id];
					});
					return next;
				});
			} catch (error) {
				if (isAbort(error)) return;
				console.error('Error fetching relationship data:', error);
				setLoadError(true);
			} finally {
				if (!controller.signal.aborted) setIsLoadingRelationship(false);
			}
		};

		const timeoutId = setTimeout(fetchRelationshipData, searchTerm ? 300 : 0);
		return () => {
			clearTimeout(timeoutId);
			controller.abort();
		};
	}, [hasRelationship, searchTerm, relationshipSlug, titleAttribute, apiBaseUrl, reloads]);

	// Ids already requested by primary key, so a record the server no longer has is
	// not re-requested every time the record map changes.
	const requestedIdsRef = useRef<Set<string>>(new Set());

	// Fetch the selected record(s) missing from the loaded options — in one request.
	useEffect(() => {
		if (!hasRelationship || !relationshipSlug || !titleAttribute) return;

		const missingIds = selectedIds.filter(
			(id: string) => !relationshipRecords[id] && !requestedIdsRef.current.has(id),
		);
		if (missingIds.length === 0) return;
		missingIds.forEach(id => requestedIdsRef.current.add(id));

		const fetchRelatedRecords = async () => {
			try {
				const fetched = await fetchRecordsByIds(apiBaseUrl, relationshipSlug, missingIds);
				const results = missingIds.filter(id => fetched[id]).map(id => ({ id, record: fetched[id] }));
				if (results.length === 0) return;

				const newFormattedLabels: Record<string, string> = {};
				results.forEach(({ id, record }) => {
					// Pre-format and cache the label for this individually fetched record
					newFormattedLabels[id] = formatOptionLabel(id, record[titleAttribute] || id, record);
				});

				setRelationshipOptions(prev => {
					const next = { ...prev };
					results.forEach(({ id, record }) => (next[id] = record[titleAttribute] || id));
					return next;
				});
				setRelationshipRecords(prev => {
					const next = { ...prev };
					results.forEach(({ id, record }) => (next[id] = record));
					return next;
				});
				// Mark these records as individually fetched and cache their formatted labels
				setIndividuallyFetchedIds(prev => {
					const newSet = new Set(prev);
					results.forEach(({ id }) => newSet.add(id));
					return newSet;
				});
				setFormattedLabels(prev => ({ ...prev, ...newFormattedLabels }));
			} catch (error) {
				console.error('Error fetching related records:', error);
			}
		};

		fetchRelatedRecords();
	}, [hasRelationship, selectedKey, relationshipRecords, relationshipSlug, titleAttribute, apiBaseUrl]);

	// Close dropdown when clicking outside
	useEffect(() => {
		const handleClickOutside = (event: MouseEvent) => {
			if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
				closeList();
			}
		};

		document.addEventListener('mousedown', handleClickOutside);
		return () => document.removeEventListener('mousedown', handleClickOutside);
	}, []);

	// A native select shows its value only once the option is there
	useEffect(() => {
		if (isNative && hasRelationship && selectedIdsRef.current.length > 0) setValue(props.name, currentValue);
	}, [isNative, hasRelationship, relationshipOptions, props.name, setValue]);

	// Use relationship options if available, otherwise use static options
	const effectiveOptions = hasRelationship ? relationshipOptions : props.options || {};

	// If native or not multiple and not creatable and not relationship, use native select
	const isEmpty = currentValue === undefined || currentValue === null || currentValue === '';
	if (isNative || (!isMultiple && !isCreatable && !hasRelationship)) {
		return (
			<div className="mb-4">
				{props.label && (
					<label {...a11y.label} className="block text-sm font-medium text-fg-secondary mb-1">
						{props.label}
						{validation.required && (
							<span className="text-danger-text ml-1" aria-hidden="true">
								*
							</span>
						)}
					</label>
				)}

				<select
					{...a11y.control}
					{...register(props.name, validation)}
					// (it would clear a stored value that is no longer an option)
					onBlur={undefined}
					disabled={locked}
					multiple={isMultiple}
					className={cn(
						'w-full px-3 py-2 border rounded-lg shadow-sm',
						'k-input',
						'focus:outline-none focus:ring-2 focus:ring-ring',
						'transition duration-150 ease-in-out',
						hasError && 'border-danger focus:ring-danger',
						locked && 'opacity-60 cursor-not-allowed',
						isMultiple && 'min-h-[120px]',
					)}>
					{/* Without an empty line the browser shows, and sends, the first option nobody chose */}
					{!isMultiple && !('' in effectiveOptions) && (props.selectablePlaceholder !== false || isEmpty) && (
						<option value="">{props.placeholder || translate('core:select.placeholder')}</option>
					)}

					{effectiveOptions &&
						Object.entries(effectiveOptions).map(([value, label]) => (
							<option key={value} value={value}>
								{label}
							</option>
						))}
				</select>

				<FieldMessages {...props} {...a11y.messages} error={error} />

				{isMultiple && !hasError && (
					<p className="mt-1 text-xs text-fg-muted">{translate('core:select.hold_ctrl')}</p>
				)}
			</div>
		);
	}

	// Enhanced multi-select with chips
	const selectedValues: string[] = isMultiple
		? Array.isArray(currentValue)
			? currentValue.filter((v): v is string => typeof v === 'string')
			: []
		: currentValue && typeof currentValue === 'string'
			? [currentValue]
			: [];

	const optionEntries = Object.entries(effectiveOptions);

	// Filter options based on search term
	// For relationship-based selects, the API already filters the results, so skip client-side filtering
	const filteredOptions = hasRelationship
		? optionEntries
		: optionEntries.filter(([value, label]) => {
				const matchesSearch = !searchTerm || label.toLowerCase().includes(searchTerm.toLowerCase());
				return matchesSearch;
			});

	// Check if we can create a new option
	const newTerm = searchTerm.trim();
	const canCreateNew =
		isCreatable &&
		newTerm &&
		!optionEntries.some(([value, label]) => label.toLowerCase() === newTerm.toLowerCase()) &&
		!selectedValues.includes(newTerm);

	// Check if we can create a new relationship record
	const canCreateRelationship = hasRelationship && props.createOptionForm;

	const toggleOption = (value: string) => {
		// When selecting a new option, format and cache its label if we have the record
		const record = relationshipRecords[value];
		if (record && !formattedLabels[value]) {
			const label = relationshipOptions[value] || value;
			const formatted = formatOptionLabel(value, label, record);
			setFormattedLabels(prev => ({ ...prev, [value]: formatted }));
			// Mark as individually fetched so it stays formatted
			setIndividuallyFetchedIds(prev => new Set(prev).add(value));
		}

		if (isMultiple) {
			const newValues = selectedValues.includes(value)
				? selectedValues.filter((v: string) => v !== value)
				: [...selectedValues, value];
			setValue(props.name, newValues, { shouldValidate: true });
		} else {
			setValue(props.name, value, { shouldValidate: true });
			closeList();
		}
		if (searchTerm) {
			setSearchTerm('');
			setActiveIndex(-1);
		}
	};

	const removeValue = (value: string) => {
		if (isMultiple) {
			const newValues = selectedValues.filter((v: string) => v !== value);
			setValue(props.name, newValues, { shouldValidate: true });
		} else {
			setValue(props.name, '', { shouldValidate: true });
		}
	};

	const createNewOption = () => {
		if (!canCreateNew) return;

		if (isMultiple) {
			const newValues = [...selectedValues, newTerm];
			setValue(props.name, newValues, { shouldValidate: true });
		} else {
			setValue(props.name, newTerm, { shouldValidate: true });
			setIsOpen(false);
		}
		setSearchTerm('');
		setActiveIndex(-1);
	};

	const handleCreateRelationshipSuccess = (newRecord: any) => {
		const id = newRecord._id || newRecord.id;
		const title = newRecord[props.relationship!.titleAttribute] || id;

		setRelationshipOptions(prev => ({ ...prev, [id]: title }));
		setRelationshipRecords(prev => ({ ...prev, [id]: newRecord }));

		// Format and cache the label for the newly created record
		const formatted = formatOptionLabel(id, title, newRecord);
		setFormattedLabels(prev => ({ ...prev, [id]: formatted }));
		setIndividuallyFetchedIds(prev => new Set(prev).add(id));

		if (isMultiple) {
			const newValues = [...selectedValues, id];
			setValue(props.name, newValues, { shouldValidate: true });
		} else {
			setValue(props.name, id, { shouldValidate: true });
		}

		setShowCreateModal(false);
		closeList();
	};

	// The rows of the open list, in the order the arrow keys go through them
	const showsOptions = !isLoadingRelationship && !loadError;
	const rows: Array<{ key: string; label: string; value?: string; choose: () => void }> = [
		...(showsOptions
			? filteredOptions.map(([value, label]) => ({
					key: `option-${value}`,
					label: formatOptionLabel(value, label, relationshipRecords[value]),
					value,
					choose: () => toggleOption(value),
				}))
			: []),
		...(canCreateNew && !canCreateRelationship
			? [
					{
						key: 'create',
						label: translate('core:select.create', { term: newTerm }),
						choose: createNewOption,
					},
				]
			: []),
		...(canCreateRelationship
			? [
					{
						key: 'create-record',
						label: props.createOptionModalHeading || translate('core:select.create_new'),
						choose: () => {
							// (the input gets the focus back from the drawer)
							isQuietFocus.current = true;
							setCreateDepth(openLayers());
							setShowCreateModal(true);
							closeList();
						},
					},
				]
			: []),
	];
	const activeRow = isOpen ? rows[activeIndex] : undefined;
	const rowId = (index: number) => `${ids}row${index}`;
	const chosenId = (index: number) => `${ids}chosen${index}`;

	const openList = () => {
		if (locked || isOpen) return;
		setActiveIndex(rows.findIndex(row => row.value !== undefined && selectedValues.includes(row.value)));
		setIsOpen(true);
	};

	const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		// An input method uses these keys itself
		if (e.nativeEvent.isComposing) return;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			if (!isOpen) return openList();
			if (rows.length === 0) return;
			const step = e.key === 'ArrowDown' ? 1 : -1;
			setActiveIndex(
				activeIndex < 0 && step < 0 ? rows.length - 1 : (activeIndex + step + rows.length) % rows.length,
			);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (!isOpen) openList();
			else if (activeRow) activeRow.choose();
			else if (canCreateNew) createNewOption();
			else if (showsOptions && filteredOptions.length === 1) toggleOption(filteredOptions[0][0]);
		} else if (e.key === 'Backspace' && !searchTerm && selectedValues.length > 0 && isMultiple) {
			removeValue(selectedValues[selectedValues.length - 1]);
		}
	};

	const getDisplayLabel = (value: string) => {
		// If we have a cached formatted label for this individually fetched record, use it
		if (formattedLabels[value]) {
			return formattedLabels[value];
		}
		// Otherwise, return the plain label
		return effectiveOptions[value] || value;
	};

	const field = register(props.name, validation);
	/** Focus the input without opening its list. */
	const focusInput = () => {
		isQuietFocus.current = true;
		inputRef.current?.focus();
		isQuietFocus.current = false;
	};

	return (
		<div className="mb-4">
			{props.label && (
				<label {...a11y.label} className="block text-sm font-medium text-fg-secondary mb-1">
					{props.label}
					{validation.required && (
						<span className="text-danger-text ml-1" aria-hidden="true">
							*
						</span>
					)}
				</label>
			)}

			{/* Hidden input for form registration; a failed submit focuses the one that is seen */}
			<input
				type="hidden"
				{...field}
				ref={element => {
					if (element) Object.defineProperty(element, 'focus', { configurable: true, value: focusInput });
					field.ref(element);
				}}
			/>

			<div
				ref={dropdownRef}
				className="relative"
				onBlur={e => {
					if (isOpen && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) closeList();
				}}>
				{/* Selected values display / Input */}
				<div
					// The focus stays in the input: it has the list's keys
					onMouseDown={e => {
						if (e.target !== inputRef.current) e.preventDefault();
					}}
					onClick={() => {
						if (locked) return;
						inputRef.current?.focus();
						if (isOpen) closeList();
						else openList();
					}}
					className={cn(
						'w-full min-h-[42px] px-3 py-2 border rounded-lg shadow-sm',
						'k-input',
						'focus-within:outline-none focus-within:ring-2',
						'transition duration-150 ease-in-out',
						hasError ? 'border-danger focus-within:ring-danger' : 'focus-within:ring-ring',
						locked ? 'opacity-60 cursor-not-allowed bg-muted' : 'cursor-pointer',
					)}>
					<div className="flex flex-wrap gap-2 items-center">
						{/* Display selected values as chips */}
						{selectedValues.map((value, index) => {
							const displayLabel = getDisplayLabel(value);

							return (
								<span
									key={value}
									className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 rounded text-sm font-medium bg-accent-soft text-accent-text">
									<span id={chosenId(index)} className="py-0.5 pr-1">
										{displayLabel}
									</span>
									{!locked && (
										<button
											type="button"
											onClick={e => {
												e.stopPropagation();
												removeValue(value);
												focusInput();
											}}
											aria-label={translate('core:common.remove_item', {
												label: displayLabel,
											})}
											className="inline-flex h-6 w-6 items-center justify-center rounded hover:text-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors">
											<Icon name="X" size={14} />
										</button>
									)}
								</span>
							);
						})}

						{/* Search/Input field */}
						<input
							ref={inputRef}
							{...a11y.control}
							type="text"
							role="combobox"
							aria-label={props.label ? undefined : props.placeholder || props.name}
							aria-expanded={isOpen}
							aria-controls={isOpen ? `${ids}list` : undefined}
							aria-activedescendant={activeRow && rowId(activeIndex)}
							aria-autocomplete="list"
							aria-describedby={
								[...selectedValues.map((_, index) => chosenId(index)), a11y.control['aria-describedby']]
									.filter(Boolean)
									.join(' ') || undefined
							}
							autoComplete="off"
							value={searchTerm}
							onChange={e => {
								setSearchTerm(e.target.value);
								setActiveIndex(-1);
								setIsOpen(true);
							}}
							onKeyDown={handleKeyDown}
							onFocus={() => {
								// (the list would cover the error below the field)
								if (!isQuietFocus.current && !hasError) openList();
								isQuietFocus.current = false;
							}}
							onClick={e => {
								e.stopPropagation();
								openList();
							}}
							placeholder={
								selectedValues.length === 0
									? props.placeholder || translate('core:select.placeholder')
									: ''
							}
							className={cn(
								'outline-none bg-transparent text-fg',
								locked && selectedValues.length > 0 ? 'w-0' : 'flex-1 min-w-[120px]',
							)}
							disabled={locked}
						/>

						{/* Dropdown arrow */}
						<Icon
							name={isOpen ? 'ChevronUp' : 'ChevronDown'}
							size={16}
							className="text-fg-muted shrink-0"
						/>
					</div>
				</div>

				{/* Dropdown menu */}
				{isOpen && !locked && (
					<div
						ref={listRef}
						onMouseDown={e => e.preventDefault()}
						className="absolute z-50 w-full mt-1 bg-raised border border-border rounded-lg shadow-lg max-h-60 overflow-auto">
						<div role="status">
							{isLoadingRelationship ? (
								<div className="px-3 py-2 text-sm text-fg-secondary flex items-center gap-2">
									<Icon name="Loader2" size={16} className="animate-spin" />
									<span>{translate('core:select.loading')}</span>
								</div>
							) : loadError ? (
								<div className="flex items-center justify-between gap-2 px-3 py-2 text-sm text-danger-text">
									<span>{translate('core:select.load_failed')}</span>
									<button
										type="button"
										onClick={() => {
											setReloads(count => count + 1);
											inputRef.current?.focus();
										}}
										className="shrink-0 rounded px-2 py-1 font-medium text-accent-text hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
										{translate('core:common.retry')}
									</button>
								</div>
							) : (
								rows.length === 0 && (
									<div className="px-3 py-2 text-sm text-fg-secondary">
										{searchTerm
											? translate('core:select.no_matching')
											: translate('core:filters.no_options')}
									</div>
								)
							)}
						</div>

						<div
							id={`${ids}list`}
							role="listbox"
							aria-label={props.label || props.placeholder || props.name}
							aria-multiselectable={isMultiple || undefined}>
							{rows.map((row, index) => {
								const isSelected = row.value !== undefined && selectedValues.includes(row.value);
								const isCreate = row.value === undefined;

								return (
									<div
										key={row.key}
										id={rowId(index)}
										role="option"
										aria-selected={isSelected}
										data-active={index === activeIndex || undefined}
										onClick={row.choose}
										className={cn(
											'px-3 py-2 cursor-pointer text-sm transition-colors hover:bg-hover',
											isSelected && 'bg-accent-soft',
											isSelected || isCreate ? 'text-accent-text' : 'text-fg',
											isCreate && 'font-medium',
											isCreate && index > 0 && 'border-t border-border',
											index === activeIndex && 'ring-2 ring-inset ring-ring',
										)}>
										{isCreate ? (
											<div className="flex items-center gap-2">
												<Icon name="Plus" size={16} />
												<span>{row.label}</span>
											</div>
										) : (
											<div className="flex items-center justify-between">
												<span>{row.label}</span>
												{isSelected && <Icon name="Check" size={16} />}
											</div>
										)}
									</div>
								);
							})}
						</div>
					</div>
				)}
			</div>

			<FieldMessages {...props} {...a11y.messages} error={error} />

			{/* Create relationship modal. On the page's body: inside this form its submit would also
			    submit this one (React's events cross a portal, so they are stopped) */}
			{canCreateRelationship &&
				showCreateModal &&
				createPortal(
					<div
						className="relative z-[80]"
						onSubmit={stopPropagation}
						onClick={stopPropagation}
						onKeyDown={stopPropagation}
						onChange={stopPropagation}
						onBlur={stopPropagation}
						onFocus={stopPropagation}>
						<FieldIdPrefixContext.Provider value={ids}>
							<ResourceFormModal
								isOpen={showCreateModal}
								onClose={() => setShowCreateModal(false)}
								mode="create"
								resourceName={props.createOptionModalHeading || translate('core:common.record')}
								resourceSlug={props.relationship!.resource || props.relationship!.name}
								apiBaseUrl={(props as any).apiBaseUrl}
								formSchema={{ type: 'form', components: props.createOptionForm || [] } as any}
								onSuccess={handleCreateRelationshipSuccess}
								depth={createDepth}
							/>
						</FieldIdPrefixContext.Provider>
					</div>,
					document.body,
				)}
		</div>
	);
}

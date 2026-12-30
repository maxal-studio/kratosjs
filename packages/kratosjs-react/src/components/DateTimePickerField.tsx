import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { useFormContext, useWatch, type RegisterOptions } from 'react-hook-form';
import { getFieldError } from '../utils/fieldErrors';
import { useFieldA11y } from '../hooks/useFieldA11y';
import { FieldProps } from '../types';
import { useValidation } from '../hooks/useValidation';
import { cn } from '../utils/classNames';
import { FieldMessages } from './utils/FieldMessages';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { formatDate as formatDateValue, plainDay } from '../utils/formatValue';

type DateInputType = 'date' | 'time' | 'datetime-local';

const pad = (part: number) => String(part).padStart(2, '0');
const dayOf = (date: Date) =>
	`${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const timeOf = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;

/** A moment with its timezone (how a stored `Date` arrives), not a time on the wall. */
const isInstant = (value: unknown) =>
	typeof value === 'string' && /^\d{4,6}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/i.test(value);

/** The time on the wall in a timezone (`2024-03-15T10:30:00`), undefined for a name the browser does not know. */
function wallTime(moment: Date, timezone: string): string | undefined {
	try {
		// (Swedish writes dates as ISO does)
		return moment.toLocaleString('sv-SE', { timeZone: timezone }).replace(' ', 'T');
	} catch {
		return undefined;
	}
}

/** The moment at which the clocks of a timezone (default: the user's) show this. */
function momentOf(wall: string, timezone?: string): Date {
	const asUtc = new Date(`${wall}Z`);
	if (!timezone || isNaN(asUtc.getTime()) || !wallTime(asUtc, timezone)) return new Date(wall);
	const offsetAt = (moment: Date) => Date.parse(`${wallTime(moment, timezone)}Z`) - moment.getTime();
	// (twice: the offset may change between the two)
	const close = new Date(asUtc.getTime() - offsetAt(asUtc));
	return new Date(asUtc.getTime() - offsetAt(close));
}

/** A stored value as its input takes it: a moment in `timezone` (default: the user's), `''` for what is no date. */
export function toDateInputValue(
	value: string | Date | null | undefined,
	type: DateInputType,
	timezone?: string,
): string {
	if (!value) return '';
	const day = plainDay(value);
	if (day && type === 'date') return day;
	const text = typeof value === 'string' ? value.trim() : '';
	if (day && text === day) return type === 'time' ? '' : `${day}T00:00`;
	if (text && !isInstant(text)) {
		const [, date, time] = text.match(/^(?:(\d{4,6}-\d{2}-\d{2})[T ])?(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/) ?? [];
		if (date && type === 'date') return date;
		// (with its seconds: the user would save it without them)
		if (time && type === 'time') return text.slice(date ? date.length + 1 : 0).replace(/\.\d+$/, '');
		if (date && time) return `${date}T${time}`;
	}
	const parsed = new Date(value);
	if (isNaN(parsed.getTime())) return '';
	const wall = timezone && wallTime(parsed, timezone);
	if (wall) return type === 'date' ? wall.slice(0, 10) : type === 'time' ? wall.slice(11, 16) : wall.slice(0, 16);
	if (type === 'date') return dayOf(parsed);
	return type === 'time' ? timeOf(parsed) : `${dayOf(parsed)}T${timeOf(parsed)}`;
}

/** Determine input type based on format */
function getInputType(format = ''): DateInputType {
	const parts = format.toLowerCase();
	if (!parts.includes('hh:mm') && !parts.includes('h:m')) return 'date';
	const hasDate = parts.includes('yyyy') || parts.includes('dd') || parts.includes('mm/');
	return hasDate ? 'datetime-local' : 'time';
}

/**
 * DateTimePicker field component
 * Renders a date/datetime input
 */
export function DateTimePickerField(props: FieldProps) {
	// View mode: render formatted display
	if (props.mode === 'view') {
		const isDay = getInputType(props.format) === 'date';
		const wall =
			!isDay && props.timezone && isInstant(props.value) && wallTime(new Date(props.value), props.timezone);
		const displayValue = formatDateValue(wall || props.value, props.displayFormat || props.format, isDay);
		return <ViewFieldWrapper label={props.label}>{displayValue}</ViewFieldWrapper>;
	}

	const {
		register,
		formState: { errors },
		control,
		setValue,
	} = useFormContext();

	const validation = useValidation(props.validation?.rules || [], props.operation, props.name, props.label);
	const error = getFieldError(errors, props.name);
	const hasError = !!error;
	const a11y = useFieldA11y(props.name, {
		error,
		required: validation.required,
		described: props.helperText || props.hint,
	});

	// Watch the current value to format it for the input
	const currentValue = useWatch({
		control,
		name: props.name,
		defaultValue: undefined,
	});

	const inputType = getInputType(props.format);
	const shown = toDateInputValue(currentValue, inputType, props.timezone);

	// A moment is sent as one, the stored one's edit too: the server would read a time without a
	// timezone in its own one
	const holdsInstant = useRef(props.instant === true);
	/** An unfinished date (a year with five digits on the way), which says nothing about the field */
	const unfinished = useRef<unknown>(undefined);
	if (!props.instant && currentValue && currentValue !== unfinished.current) {
		holdsInstant.current = isInstant(currentValue);
	}
	const toStoredValue = (value: any) => {
		const isTyped = Boolean(value) && toDateInputValue(value, inputType, props.timezone) === value;
		if (inputType !== 'datetime-local' || !holdsInstant.current || !isTyped) return value;
		const moment = momentOf(value, props.timezone);
		if (!isNaN(moment.getTime()) && moment.getFullYear() < 10_000) return moment.toISOString();
		unfinished.current = value;
		return value;
	};

	// The default of a `Date` property may be a time on the wall (`2026-01-01T09:00`)
	useEffect(() => {
		if (!props.instant || !currentValue || isInstant(currentValue)) return;
		const moment = toStoredValue(shown);
		if (isInstant(moment)) setValue(props.name, moment);
	}, []);

	// `register` writes the stored value into the input, which takes only its own format
	const input = useRef<HTMLInputElement | null>(null);
	useLayoutEffect(() => {
		if (input.current && input.current.value !== shown) input.current.value = shown;
	});
	const field = register(props.name, { ...validation, setValueAs: toStoredValue } as RegisterOptions);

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

			<input
				{...a11y.control}
				type={inputType}
				{...field}
				// (it would take the value from the input, which may show less of it)
				onBlur={undefined}
				ref={element => {
					field.ref(element);
					input.current = element;
				}}
				value={shown}
				disabled={props.disabled}
				readOnly={props.readOnly}
				min={toDateInputValue(props.minDate, inputType, props.timezone) || undefined}
				max={toDateInputValue(props.maxDate, inputType, props.timezone) || undefined}
				className={cn(
					'w-full px-3 py-2 border rounded-lg shadow-sm',
					'k-input',
					'focus:outline-none focus:ring-2 focus:ring-ring',
					'transition duration-150 ease-in-out',
					hasError && 'border-danger focus:ring-danger',
					props.disabled && 'opacity-60 cursor-not-allowed',
					props.readOnly && 'bg-muted',
				)}
			/>

			<FieldMessages {...props} {...a11y.messages} error={error} />
		</div>
	);
}

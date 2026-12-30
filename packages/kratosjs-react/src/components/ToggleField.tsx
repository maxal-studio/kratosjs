import React from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { getFieldError } from '../utils/fieldErrors';
import { useFieldA11y } from '../hooks/useFieldA11y';
import { FieldProps } from '../types';
import { useValidation } from '../hooks/useValidation';
import { lockedRules } from '../utils/lockedRules';
import { cn } from '../utils/classNames';
import { Icon } from './utils/Icon';
import { FieldMessages } from './utils/FieldMessages';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { formatBoolean } from '../utils/formatValue';

/**
 * Toggle field component
 * Renders a toggle switch with custom colors
 */
export function ToggleField(props: FieldProps) {
	// View mode: render formatted display
	if (props.mode === 'view') {
		const value = props.value;
		const displayValue = formatBoolean(value);
		const isChecked = Boolean(value);

		const onColor = 'text-success-text';
		const offColor = 'text-danger-text';

		return (
			<ViewFieldWrapper label={props.label}>
				<div className="flex items-center gap-3">
					<span className={cn(isChecked ? onColor : offColor)}>{displayValue}</span>
				</div>
			</ViewFieldWrapper>
		);
	}

	const {
		register,
		control,
		formState: { errors },
	} = useFormContext();

	const validation = useValidation(props.validation?.rules || [], props.operation, props.name, props.label);
	const error = getFieldError(errors, props.name);
	const hasError = !!error;
	const locked = props.disabled || props.readOnly;
	const a11y = useFieldA11y(props.name, {
		error,
		required: validation.required,
		described: props.helperText || props.hint,
	});

	// Watch the toggle state
	const isChecked = useWatch({ control, name: props.name, defaultValue: props.default || false });

	// Map color names to Tailwind classes
	const getColorClass = (color?: string) => {
		const colorMap: Record<string, string> = {
			success: 'bg-green-600 dark:bg-green-500',
			danger: 'bg-red-600 dark:bg-red-500',
			warning: 'bg-yellow-600 dark:bg-yellow-500',
			info: 'bg-accent',
			primary: 'bg-accent',
		};
		return colorMap[color || ''] || 'bg-accent';
	};

	// Map semantic color names to Tailwind classes; pass through full class strings as-is
	const resolveTrackColor = (color: string | undefined, fallback: string): string[] => {
		if (!color) return fallback.split(/\s+/);
		if (/\b(bg|text)-/.test(color)) return color.split(/\s+/);
		return getColorClass(color).split(/\s+/);
	};

	const onColor = resolveTrackColor(props.onColor, 'bg-accent');
	const offColor = resolveTrackColor(props.offColor, 'bg-input-border');

	return (
		<div className="mb-4">
			<div className="relative flex items-center justify-between">
				<div className="flex-1">
					{props.label && (
						<label {...a11y.label} className="block text-sm font-medium text-fg-secondary">
							{props.label}
							{validation.required && (
								<span className="text-danger-text ml-1" aria-hidden="true">
									*
								</span>
							)}
						</label>
					)}
				</div>

				{/* The switch for the keyboard and screen readers; the label after it is what is seen */}
				<input
					{...a11y.control}
					aria-label={props.label ? undefined : props.name}
					type="checkbox"
					role="switch"
					{...register(props.name, locked ? lockedRules(validation) : validation)}
					disabled={locked}
					className="peer sr-only"
				/>
				<label
					htmlFor={a11y.control.id}
					className={cn(
						'relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent',
						'transition-colors duration-200 ease-in-out',
						'peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface',
						hasError ? 'ring-2 ring-danger peer-focus-visible:ring-danger' : 'peer-focus-visible:ring-ring',
						...(isChecked ? onColor : offColor),
						locked ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer',
					)}>
					<span
						className={cn(
							'pointer-events-none inline-flex items-center justify-center h-5 w-5 transform rounded-full bg-white dark:bg-gray-200 shadow ring-0',
							'transition duration-200 ease-in-out',
							isChecked ? 'translate-x-5' : 'translate-x-0',
						)}>
						{props.onIcon && isChecked && <Icon name={props.onIcon} size={12} className="text-green-600" />}
						{props.offIcon && !isChecked && (
							<Icon name={props.offIcon} size={12} className="text-gray-500" />
						)}
					</span>
				</label>
			</div>

			<FieldMessages {...props} {...a11y.messages} error={error} />
		</div>
	);
}

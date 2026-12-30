import React from 'react';
import { useFormContext } from 'react-hook-form';
import { getFieldError } from '../utils/fieldErrors';
import { useFieldA11y } from '../hooks/useFieldA11y';
import { FieldProps } from '../types';
import { useValidation } from '../hooks/useValidation';
import { lockedRules } from '../utils/lockedRules';
import { cn } from '../utils/classNames';
import { FieldMessages } from './utils/FieldMessages';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { formatSelectLabel } from '../utils/formatValue';

/**
 * Radio field component
 * Renders a radio button group
 */
export function RadioField(props: FieldProps) {
	// View mode: render formatted display
	if (props.mode === 'view') {
		const value = props.value;
		const displayValue = formatSelectLabel(value, props.options);
		return <ViewFieldWrapper label={props.label}>{displayValue}</ViewFieldWrapper>;
	}

	const {
		register,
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

	return (
		<div className="mb-4">
			{props.label && (
				<div id={a11y.label.id} className="block text-sm font-medium text-fg-secondary mb-2">
					{props.label}
					{validation.required && (
						<span className="text-danger-text ml-1" aria-hidden="true">
							*
						</span>
					)}
				</div>
			)}

			<div
				{...a11y.control}
				role="radiogroup"
				aria-labelledby={props.label ? a11y.label.id : undefined}
				aria-disabled={locked || undefined}
				className="space-y-2">
				{props.options &&
					Object.entries(props.options).map(([value, label]) => (
						<div key={value} className="flex items-center">
							<input
								id={`${a11y.control.id}-${value}`}
								type="radio"
								{...register(props.name, locked ? lockedRules(validation) : validation)}
								// (it would clear a stored value that is no longer an option)
								onBlur={undefined}
								value={value}
								disabled={locked}
								className={cn(
									'w-4 h-4 border',
									'text-accent-text dark:text-accent-text',
									'k-input',
									'focus:ring-2 focus:ring-ring',
									'transition duration-150 ease-in-out',
									hasError && 'border-danger',
									locked && 'opacity-60 cursor-not-allowed',
								)}
							/>
							<label
								htmlFor={`${a11y.control.id}-${value}`}
								className={cn(
									'ml-3 text-sm text-fg-secondary',
									locked && 'opacity-60 cursor-not-allowed',
								)}>
								{label}
							</label>
						</div>
					))}
			</div>

			<FieldMessages {...props} {...a11y.messages} error={error} />
		</div>
	);
}

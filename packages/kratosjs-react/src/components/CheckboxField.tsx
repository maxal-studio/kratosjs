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
import { formatBoolean } from '../utils/formatValue';
import { Icon } from './utils/Icon';

/**
 * Checkbox field component
 * Renders a single checkbox input
 */
export function CheckboxField(props: FieldProps) {
	// View mode: render formatted display
	if (props.mode === 'view') {
		const value = props.value;
		const displayValue = formatBoolean(value);
		return (
			<ViewFieldWrapper label={props.label}>
				<div className="flex items-center gap-2">
					{value ? (
						<Icon name="Check" size={16} className="text-success-text" />
					) : (
						<Icon name="X" size={16} className="text-fg-muted" />
					)}
					<span>{displayValue}</span>
				</div>
			</ViewFieldWrapper>
		);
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
			<div className="flex items-start">
				<div className="flex items-center h-5">
					<input
						{...a11y.control}
						type="checkbox"
						{...register(props.name, locked ? lockedRules(validation) : validation)}
						disabled={locked}
						className={cn(
							'w-4 h-4 border rounded',
							'text-accent-text dark:text-accent-text',
							'k-input',
							'focus:ring-2 focus:ring-ring',
							'transition duration-150 ease-in-out',
							hasError && 'border-danger',
							locked && 'opacity-60 cursor-not-allowed',
						)}
					/>
				</div>

				{props.label && (
					<div className="ml-3">
						<label {...a11y.label} className="text-sm font-medium text-fg-secondary">
							{props.label}
							{validation.required && (
								<span className="text-danger-text ml-1" aria-hidden="true">
									*
								</span>
							)}
						</label>
					</div>
				)}
			</div>

			<div className="ml-7">
				<FieldMessages {...props} {...a11y.messages} error={error} />
			</div>
		</div>
	);
}

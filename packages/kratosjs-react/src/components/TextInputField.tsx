import React from 'react';
import { useFormContext } from 'react-hook-form';
import { getFieldError } from '../utils/fieldErrors';
import { useFieldA11y } from '../hooks/useFieldA11y';
import { FieldProps } from '../types';
import { useValidation } from '../hooks/useValidation';
import { cn } from '../utils/classNames';
import { FieldMessages } from './utils/FieldMessages';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { formatNumber } from '../utils/formatValue';
import { SafeHtml } from './utils/SafeHtml';

/**
 * TextInput field component
 * Renders text, email, password, number, tel, and url inputs
 */
export function TextInputField(props: FieldProps) {
	// View mode: render formatted display
	if (props.mode === 'view') {
		const value = props.value;
		let displayValue: React.ReactNode = value;

		// Format numbers if inputType is numeric
		if (props.inputType === 'number' && value !== null && value !== undefined) {
			displayValue = formatNumber(value);
		} else if (value === null || value === undefined) {
			displayValue = '-';
		} else if (props.renderHtml && (typeof value === 'string' || typeof value === 'number')) {
			displayValue = <SafeHtml className="kratosjshtml-content" html={String(value)} />;
		} else {
			// If is object, convert it into a ul list
			if (typeof value === 'object') {
				displayValue = (
					<div className="space-y-2">
						{Object.entries(value).map(([key, value]) => (
							<div key={key}>
								<b>{key}</b> : {typeof value === 'object' ? JSON.stringify(value) : String(value)}
							</div>
						))}
					</div>
				);
			} else {
				displayValue = String(value);
			}
		}

		return <ViewFieldWrapper label={props.label}>{displayValue}</ViewFieldWrapper>;
	}

	const {
		register,
		formState: { errors },
	} = useFormContext();

	const validation = useValidation(props.validation?.rules || [], props.operation, props.name, props.label);
	const error = getFieldError(errors, props.name);
	const hasError = !!error;
	const a11y = useFieldA11y(props.name, {
		error,
		required: validation.required,
		described: props.helperText || props.hint,
	});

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
				type={props.inputType || 'text'}
				{...register(props.name, validation)}
				placeholder={props.placeholder}
				disabled={props.disabled}
				readOnly={props.readOnly}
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

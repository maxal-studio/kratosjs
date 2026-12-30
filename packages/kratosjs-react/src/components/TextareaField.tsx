import React from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { getFieldError } from '../utils/fieldErrors';
import { useFieldA11y } from '../hooks/useFieldA11y';
import { FieldProps } from '../types';
import { useValidation } from '../hooks/useValidation';
import { cn } from '../utils/classNames';
import { FieldMessages } from './utils/FieldMessages';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { formatTextarea } from '../utils/formatValue';
import { SafeHtml } from './utils/SafeHtml';

/**
 * Textarea field component
 * Renders multi-line text input with character count
 */
export function TextareaField(props: FieldProps) {
	// View mode: render formatted display
	if (props.mode === 'view') {
		const value = props.value;
		const displayValue =
			props.renderHtml && value != null && (typeof value === 'string' || typeof value === 'number') ? (
				<SafeHtml className="kratosjshtml-content" html={String(value)} />
			) : (
				formatTextarea(value)
			);
		return <ViewFieldWrapper label={props.label}>{displayValue}</ViewFieldWrapper>;
	}

	const {
		register,
		control,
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

	// Watch the field value for character count
	const value = useWatch({ control, name: props.name, defaultValue: '' });
	const currentLength = value?.length || 0;
	const maxLength = props.maxLength;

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

			<textarea
				{...a11y.control}
				{...register(props.name, validation)}
				placeholder={props.placeholder}
				disabled={props.disabled}
				readOnly={props.readOnly}
				rows={props.rows || 4}
				cols={props.cols}
				className={cn(
					'w-full px-3 py-2 border rounded-lg shadow-sm',
					'k-input',
					'focus:outline-none focus:ring-2 focus:ring-ring',
					'transition duration-150 ease-in-out',
					'resize-y',
					hasError && 'border-danger focus:ring-danger',
					props.disabled && 'opacity-60 cursor-not-allowed',
					props.readOnly && 'bg-muted',
				)}
			/>

			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0 flex-1">
					<FieldMessages {...props} {...a11y.messages} error={error} />
				</div>
				{maxLength && (
					<p
						className={cn(
							'mt-1 text-xs',
							currentLength > maxLength ? 'text-danger-text font-medium' : 'text-fg-muted',
						)}>
						{currentLength} / {maxLength}
					</p>
				)}
			</div>
		</div>
	);
}

import React from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { getFieldError } from '../utils/fieldErrors';
import { useFieldA11y } from '../hooks/useFieldA11y';
import { FieldProps } from '../types';
import { useValidation } from '../hooks/useValidation';
import { cn } from '../utils/classNames';
import { FieldMessages } from './utils/FieldMessages';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';
import { translate } from '../i18n/activeLocale';

/**
 * ColorPicker field component
 * Renders a color input with preview
 */
export function ColorPickerField(props: FieldProps) {
	// View mode: render formatted display
	if (props.mode === 'view') {
		const value = props.value || '#000000';
		return (
			<ViewFieldWrapper label={props.label}>
				<div className="flex items-center gap-3">
					<div className="w-8 h-8 rounded border border-border" style={{ backgroundColor: value }} />
					<span className="text-fg font-mono">{value}</span>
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

	// Watch the color value for preview
	const colorValue = useWatch({ control, name: props.name, defaultValue: props.default || '#000000' });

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

			<div className="flex items-center gap-3">
				<input
					{...a11y.control}
					type="color"
					{...register(props.name, validation)}
					// (it would store black for a value the input cannot show)
					onBlur={undefined}
					disabled={locked}
					className={cn(
						'h-10 w-20 border rounded-lg cursor-pointer',
						'k-input',
						'focus:outline-none focus:ring-2 focus:ring-ring',
						'transition duration-150 ease-in-out',
						hasError && 'border-danger focus:ring-danger',
						locked && 'opacity-60 cursor-not-allowed',
					)}
				/>

				<div className="flex-1">
					<input
						type="text"
						value={colorValue ?? ''}
						readOnly
						aria-label={translate('core:a11y.color_value')}
						className={cn(
							'w-full px-3 py-2 border rounded-lg shadow-sm',
							'bg-muted text-fg border-border text-sm font-mono',
						)}
					/>
				</div>

				<div
					className="h-10 w-10 rounded-lg border-2 border-border shadow-sm"
					style={{ backgroundColor: colorValue }}
					title={translate('core:a11y.color_preview')}
				/>
			</div>

			<FieldMessages {...props} {...a11y.messages} error={error} />
		</div>
	);
}

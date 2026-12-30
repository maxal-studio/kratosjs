import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useForm, FormProvider } from 'react-hook-form';
import { RowScopeContext } from './runtime/valueScope';
import { FormRendererProps } from './types';
import { FieldRenderer } from './FieldRenderer';
import { cn } from './utils/classNames';
import { getGridClasses } from './components/utils/layoutHelpers';
import { Button } from './components/ui/Button';
import { SerializedComponent } from '@maxal_studio/kratosjs';
import { getChildComponents, isArrayScope } from './runtime/formTraversal';
import { useTranslation } from './i18n/useTranslation';
import { Slot } from './slots/Slot';
import { FormInputContext } from './hooks/useFormInput';
import { useDirtyForm } from './hooks/useDirtyForm';
import { useFailedSubmit } from './hooks/useFailedSubmit';
import { FieldIdPrefixContext } from './hooks/useFieldId';
import { extractDefaultValues } from './utils/defaultValues';
import { isWithin } from './utils/fieldErrors';
import { focusField, focusFirstError } from './utils/focusField';
import { serverFieldError } from './utils/serverFieldError';
import { MaskedFormContext, splitMasks, withoutUnchanged } from './masked/MaskedForm';

/** The names of the form's masked fields (a Repeater's rows are their own scope). */
function maskedFieldNames(components: SerializedComponent[], names = new Set<string>()): Set<string> {
	for (const component of components) {
		if (component.masked && component.name) names.add(component.name);
		if (!isArrayScope(component)) maskedFieldNames(getChildComponents(component), names);
	}
	return names;
}

/** The names of the fields with `.autofocus()` (not those in a Repeater's rows). */
function autofocusNames(components: SerializedComponent[]): string[] {
	return components.flatMap(component => [
		...(component.autofocus === true && component.name ? [component.name] : []),
		...(isArrayScope(component) ? [] : autofocusNames(getChildComponents(component))),
	]);
}

/**
 * FormRenderer component
 * Main component that accepts JSON schema and renders the form
 */
export function FormRenderer({
	schema,
	onSubmit,
	defaultValues = {},
	className,
	apiBaseUrl,
	resource,
	operation,
	onCancel,
	submitLabel,
	children,
	onDirtyChange,
}: FormRendererProps) {
	const { t } = useTranslation();
	// Extract default values from schema and merge with user-provided defaults
	// (a masked value of the edited record is shown, but is no form value: it is never sent back)
	const { values: mergedDefaults, masks } = useMemo(() => {
		const values = { ...extractDefaultValues(schema.components), ...defaultValues };
		const names = operation === 'edit' ? maskedFieldNames(schema.components) : new Set<string>();
		return splitMasks(values, name => names.has(name));
	}, [schema.components, defaultValues, operation]);
	const [changing, setChangingNames] = useState<ReadonlySet<string>>(() => new Set());
	const setChanging = useCallback((name: string, next: boolean) => {
		setChangingNames(current => {
			const names = new Set(current);
			if (next) names.add(name);
			else names.delete(name);
			return names;
		});
	}, []);
	const maskedForm = useMemo(() => ({ masks, changing, setChanging }), [masks, changing, setChanging]);

	const methods = useForm({
		defaultValues: mergedDefaults,
		mode: 'onChange', // Validate and re-validate on change
		shouldFocusError: false, // Its tab or section has to open first (below)
	});
	const dirtyForm = useDirtyForm(methods, changing, onDirtyChange);
	const [resets, setResets] = useState(0);
	const { setPending } = dirtyForm;
	const formInput = useMemo(() => ({ resets, setPending }), [resets, setPending]);

	// The server's errors: they go when their field changes, and never hold up the next submit
	const serverErrors = useRef(new Set<string>());
	const { watch, clearErrors, setError } = methods;
	useEffect(() => {
		const subscription = watch((_values, { name: changed }) => {
			if (!changed) return;
			for (const name of serverErrors.current) {
				if (!isWithin(name, changed) && !isWithin(changed, name)) continue;
				serverErrors.current.delete(name);
				clearErrors(name);
			}
		});
		return () => subscription.unsubscribe();
	}, [watch, clearErrors]);

	const handleSubmit = async (data: any) => {
		const input = dirtyForm.current();
		try {
			await onSubmit(withoutUnchanged(data, maskedForm));
			dirtyForm.settle(input);
		} catch (error) {
			const fieldError = serverFieldError(error, schema.components);
			if (fieldError) {
				serverErrors.current.add(fieldError.name);
				setError(fieldError.name, { type: 'server', message: fieldError.message });
			} else if ((error as Error | undefined)?.name !== 'AbortError') {
				console.error('Form submission error:', error);
			}
		}
	};

	// The first field with an error gets the focus, once the tabs and sections around it are open
	// (they open in the same pass as `failed` is set)
	const formElement = useRef<HTMLFormElement>(null);
	const idPrefix = useContext(FieldIdPrefixContext);
	const [failed, setFailed] = useState<object | null>(null);
	useFailedSubmit(methods, () => setFailed({}));
	useEffect(() => {
		if (failed && formElement.current) focusFirstError(formElement.current, methods.formState.errors, idPrefix);
	}, [failed]);

	useEffect(() => {
		const names = autofocusNames(schema.components);
		if (names.length > 0 && formElement.current) focusField(formElement.current, names, idPrefix);
	}, []);

	// Calculate grid classes based on the columns prop (static class maps — purge-safe)
	const formGridClasses =
		!schema.columns || schema.columns === 1 ? 'space-y-6' : `${getGridClasses(schema.columns)} gap-y-4`;

	return (
		<FormProvider {...methods}>
			<MaskedFormContext.Provider value={maskedForm}>
				<FormInputContext.Provider value={formInput}>
					{/* A form opened from a Repeater row (creating a related record) is not in that row */}
					<RowScopeContext.Provider value={null}>
						{children}
						<form
							ref={formElement}
							{...dirtyForm.listeners}
							onSubmit={event => {
								clearErrors([...serverErrors.current]);
								serverErrors.current.clear();
								return methods.handleSubmit(handleSubmit)(event);
							}}
							className={cn(className)}
							noValidate>
							{!onCancel && (
								<Slot
									name="form.header"
									context={{ resourceSlug: resource, record: defaultValues, schema }}
									as="div"
									className="mb-4 space-y-3 empty:hidden"
								/>
							)}
							<div className={formGridClasses}>
								{schema.components.map((field, index) => (
									<FieldRenderer
										key={field.name || index}
										field={field}
										apiBaseUrl={apiBaseUrl}
										resource={resource}
										operation={operation}
										mode="edit"
									/>
								))}
							</div>

							<div className="flex flex-wrap items-center justify-end gap-3 pt-6">
								{!onCancel && (
									<Slot
										name="form.footer"
										context={{ resourceSlug: resource, record: defaultValues, schema }}
										as="div"
										className="mr-auto flex flex-wrap items-center gap-2 empty:hidden"
									/>
								)}
								<Button
									variant="secondary"
									onClick={() => {
										if (onCancel) return onCancel();
										methods.reset();
										setResets(count => count + 1);
										// Every masked field goes back to its mask
										setChangingNames(new Set());
										dirtyForm.settle(null);
									}}>
									{t(onCancel ? 'core:common.cancel' : 'core:common.reset')}
								</Button>
								<Button type="submit" loading={methods.formState.isSubmitting}>
									{methods.formState.isSubmitting
										? t('core:common.submitting')
										: (submitLabel ?? t('core:common.submit'))}
								</Button>
							</div>
						</form>
					</RowScopeContext.Provider>
				</FormInputContext.Provider>
			</MaskedFormContext.Provider>
		</FormProvider>
	);
}

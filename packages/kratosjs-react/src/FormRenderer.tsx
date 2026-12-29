import React, { useCallback, useMemo, useState } from 'react';
import { useForm, FormProvider } from 'react-hook-form';
import { RowScopeContext } from './runtime/valueScope';
import { FormRendererProps } from './types';
import { FieldRenderer } from './FieldRenderer';
import { cn } from './utils/classNames';
import { getGridClasses } from './components/utils/layoutHelpers';
import { Button } from './components/ui/Button';
import { SerializedComponent } from '@maxal_studio/kratosjs';
import { getChildComponents, isArrayScope, isLayout } from './runtime/formTraversal';
import { useTranslation } from './i18n/useTranslation';
import { Slot } from './slots/Slot';
import { MaskedFormContext, splitMasks, withoutUnchanged } from './masked/MaskedForm';

/**
 * Extract default values from a schema using the declarative children contract.
 * Layout containers are transparent (recurse into children); array-scope
 * containers (repeaters) seed their own array value from the item template; leaf
 * fields contribute their `default`.
 */
function extractDefaultValues(components: SerializedComponent[]): Record<string, any> {
	const defaults: Record<string, any> = {};

	components.forEach(component => {
		// Array-scope container (Repeater): seed the array value, never leak item fields.
		if (isArrayScope(component)) {
			if (!component.name) return;
			const template = getChildComponents(component);

			if (component.default !== undefined && Array.isArray(component.default)) {
				defaults[component.name] = component.default;
				return;
			}

			const count =
				typeof component.defaultItems === 'number' && component.defaultItems > 0
					? component.defaultItems
					: typeof (component as any).minItems === 'number' && (component as any).minItems > 0
						? ((component as any).minItems as number)
						: 0;

			if (count > 0 && template.length > 0) {
				const itemDefaults = extractDefaultValues(template);
				defaults[component.name] = Array.from({ length: count }, () => ({ ...itemDefaults }));
			}
			return;
		}

		// Layout container: transparent, recurse into children.
		if (isLayout(component)) {
			Object.assign(defaults, extractDefaultValues(getChildComponents(component)));
			return;
		}

		// Leaf field with a default value.
		if (component.name && component.default !== undefined) {
			defaults[component.name] = component.default;
		}
	});

	return defaults;
}

/** The names of the form's masked fields (a Repeater's rows are their own scope). */
function maskedFieldNames(components: SerializedComponent[], names = new Set<string>()): Set<string> {
	for (const component of components) {
		if (component.masked && component.name) names.add(component.name);
		if (!isArrayScope(component)) maskedFieldNames(getChildComponents(component), names);
	}
	return names;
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
	});

	const handleSubmit = async (data: any) => {
		try {
			await onSubmit(withoutUnchanged(data, maskedForm));
		} catch (error) {
			console.error('Form submission error:', error);
		}
	};

	// Calculate grid classes based on the columns prop (static class maps — purge-safe)
	const formGridClasses =
		!schema.columns || schema.columns === 1 ? 'space-y-6' : `${getGridClasses(schema.columns)} gap-y-4`;

	return (
		<FormProvider {...methods}>
			<MaskedFormContext.Provider value={maskedForm}>
				{/* A form opened from a Repeater row (creating a related record) is not in that row */}
				<RowScopeContext.Provider value={null}>
					{children}
					<form onSubmit={methods.handleSubmit(handleSubmit)} className={cn(className)} noValidate>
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
									// Every masked field goes back to its mask
									setChangingNames(new Set());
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
			</MaskedFormContext.Provider>
		</FormProvider>
	);
}

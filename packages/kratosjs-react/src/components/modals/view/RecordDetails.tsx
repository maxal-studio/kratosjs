import React from 'react';
import { SerializedColumn, SerializedForm } from '@maxal_studio/kratosjs';
import { FieldRenderer } from '../../../FieldRenderer';
import { cn } from '../../../utils/classNames';
import { getGridClasses } from '../../utils/layoutHelpers';
import { ViewRecordContext } from '../../../runtime/valueScope';
import { isMask, MaskedRecordProvider } from '../../../masked/MaskedRecord';
import { MaskedValue } from '../../../masked/MaskedValue';
import { useColumnRegistry } from '../../../contexts/ColumnRegistryContext';
import { isEditableColumn, ReadOnlyCell } from '../../columns/ReadOnlyCell';
import { ViewFieldWrapper } from '../../utils/ViewFieldWrapper';
import { translate } from '../../../i18n/activeLocale';

export interface RecordDetailsProps {
	formSchema: SerializedForm;
	recordData: Record<string, any>;
	apiBaseUrl?: string;
	resourceSlug: string;
	/** The record's key: a masked value is revealed for it */
	recordId?: string | number;
}

/** A column of a resource without a form, as its cell shows it, with the whole text. */
function ColumnValue({ column, record }: { column: SerializedColumn; record: Record<string, any> }) {
	const columnRegistry = useColumnRegistry();
	const value = record[column.name];
	if (column.masked && isMask(value)) {
		return <MaskedValue mask={value} field={column.name} label={column.label} masked={column.masked} />;
	}
	if (value === undefined || value === null || value === '') return <span className="text-fg-secondary">-</span>;
	if (isEditableColumn(column)) return <ReadOnlyCell column={column} value={value} />;
	const Column = columnRegistry[column.type];
	if (!Column) return <>{translate('core:state.unknown_column', { type: column.type })}</>;
	const whole = { ...column, wrap: true, limit: undefined, lineClamp: undefined };
	return <Column column={whole} record={record} rowIndex={0} rowName={String(column.label || column.name)} />;
}

/**
 * The "Details" tab of the view modal: every form component in view mode against the loaded
 * record, or the table's columns when the resource has no form.
 */
export function RecordDetails({ formSchema, recordData, apiBaseUrl, resourceSlug, recordId }: RecordDetailsProps) {
	const { viewColumns } = formSchema;
	if (viewColumns?.length) {
		return (
			<MaskedRecordProvider apiBaseUrl={apiBaseUrl} resource={resourceSlug} recordId={recordId}>
				<div className="p-6">
					{viewColumns.map(column => (
						<ViewFieldWrapper key={column.name} label={column.label || column.name}>
							<ColumnValue column={column} record={recordData} />
						</ViewFieldWrapper>
					))}
				</div>
			</MaskedRecordProvider>
		);
	}

	const componentsArray = formSchema.components;

	if (!componentsArray || !Array.isArray(componentsArray) || componentsArray.length === 0) {
		return <div className="py-8 text-center text-fg-secondary">{translate('core:state.no_fields')}</div>;
	}

	const detailsGridClasses =
		!formSchema.columns || formSchema.columns === 1 ? 'space-y-0' : getGridClasses(formSchema.columns, 'gap-0');

	return (
		<MaskedRecordProvider apiBaseUrl={apiBaseUrl} resource={resourceSlug} recordId={recordId}>
			<ViewRecordContext.Provider value={recordData}>
				<div className={cn('p-6', detailsGridClasses)}>
					{componentsArray.map((component: any, index: number) => {
						const fieldValue = component.name ? recordData[component.name] : undefined;

						// Layout components (Group, Section, Tabs, Repeater) need the full
						// record so nested fields can resolve their values.
						const needsRecordData =
							Boolean(component.needsRecordData) ||
							Boolean(component.schema && component.schema.length > 0);

						const componentWithValue = {
							...component,
							value: fieldValue,
							mode: 'view',
							...(needsRecordData ? { _recordData: recordData } : {}),
						};

						return (
							<FieldRenderer
								key={component.name || index}
								field={componentWithValue}
								mode="view"
								value={fieldValue}
								apiBaseUrl={apiBaseUrl}
								resource={resourceSlug}
								operation="view"
							/>
						);
					})}
				</div>
			</ViewRecordContext.Provider>
		</MaskedRecordProvider>
	);
}

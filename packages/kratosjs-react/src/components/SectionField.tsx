import React, { useId, useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { ChevronRight, ChevronDown } from 'lucide-react';
import { FieldProps } from '../types';
import { FieldRenderer } from '../FieldRenderer';
import { useFailedSubmit } from '../hooks/useFailedSubmit';
import { cn } from '../utils/classNames';
import { hasErrorIn } from '../utils/fieldErrors';
import { Icon } from './utils/Icon';
import { getFieldLayoutClasses } from './utils/layoutHelpers';

/** The depths styles.css has a dark background for. */
const MAX_DEPTH = 8;

export function SectionField({
	heading,
	description,
	icon,
	collapsible,
	collapsed: initialCollapsed = true,
	compact,
	aside,
	mode,
	schema,
	columns,
	disabled,
	value,
	_recordData,
	operation,
	apiBaseUrl,
	resource,
	isLastSectionInParent,
	sectionDepth = 0,
}: FieldProps & {
	_recordData?: any;
	isLastSectionInParent?: boolean;
	sectionDepth?: number;
	apiBaseUrl?: string;
	resource?: string;
}) {
	const contentId = useId();
	const [isCollapsed, setIsCollapsed] = useState(initialCollapsed);
	const fields = Array.isArray(schema) ? schema : [];
	const isViewMode = mode === 'view';

	useFailedSubmit(useFormContext(), errors => {
		if (hasErrorIn(fields as any, errors)) setIsCollapsed(false);
	});

	if (!heading && !description && fields.length === 0) {
		// Nothing in it - just a visual separator
		return <div className="my-6 border-t border-border" />;
	}

	// Without a toggle to open it (nor in a view) a section is never closed
	const hasToggle = Boolean(collapsible && !isViewMode && (heading || description));
	const isClosed = hasToggle && isCollapsed;
	const toggle = (text: string) => {
		const Chevron = isClosed ? ChevronRight : ChevronDown;
		return (
			<button
				type="button"
				aria-expanded={!isClosed}
				aria-controls={contentId}
				onClick={() => setIsCollapsed(!isCollapsed)}
				className="flex items-center gap-2 rounded text-left hover:text-fg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
				{text}
				<Chevron size={16} className="shrink-0 text-fg-muted" aria-hidden />
			</button>
		);
	};

	// In view mode, use _recordData if provided, otherwise use value
	const recordData = isViewMode && _recordData ? _recordData : value || {};

	// At each level, the last section has no border below and no separator after it
	const lastSectionIndex = fields.reduce((last, f, i) => (f.type === 'section' ? i : last), -1);
	const hasNestedSections = lastSectionIndex >= 0;
	const isLast = Boolean(isLastSectionInParent);

	return (
		<div className={hasNestedSections && !isLast ? (compact ? 'my-4' : 'my-6') : undefined}>
			<div className={aside ? 'flex gap-6' : undefined}>
				{(heading || description || icon) && (
					<div className={aside ? 'w-1/3' : 'mb-4'}>
						<div className="flex items-center gap-2">
							{icon && <Icon name={icon} size={20} className="text-fg-muted" />}
							{heading && (
								<h3 className={cn('font-semibold text-fg', aside ? 'text-lg' : 'text-xl')}>
									{hasToggle ? toggle(heading) : heading}
								</h3>
							)}
						</div>
						{description && (
							<div className="mt-1 text-sm text-fg-secondary">
								{hasToggle && !heading ? toggle(description) : description}
							</div>
						)}
					</div>
				)}

				{/* Mounted while closed: its fields are checked and sent like those of an open section */}
				<div id={contentId} hidden={isClosed} className={aside ? 'flex-1' : undefined}>
					{fields.length > 0 && (
						<div
							className={cn(
								'section-depth-bg mb-2 rounded-lg border border-border p-4',
								// Alternating, so that shades never add up to one that text is hard to read on
								// (dark mode has a solid colour for each depth in styles.css)
								sectionDepth % 2 === 0 ? 'bg-black/[0.03]' : 'bg-surface',
								isLast && 'border-b-0',
								!aside && !isLast && hasNestedSections && 'mt-4',
							)}
							data-section-depth={Math.min(sectionDepth + 1, MAX_DEPTH)}>
							<div className={getFieldLayoutClasses(columns)}>
								{fields.map((field, index) => {
									const isSection = field.type === 'section';
									const nestedField = {
										...field,
										disabled: disabled || field.disabled,
										mode: mode || field.mode,
										isLastSectionInParent: isSection ? index === lastSectionIndex : undefined,
										sectionDepth: isSection ? sectionDepth + 1 : undefined,
									};
									return (
										<FieldRenderer
											key={index}
											field={nestedField as FieldProps}
											mode={mode}
											value={isViewMode && field.name ? recordData[field.name] : undefined}
											operation={operation}
											apiBaseUrl={apiBaseUrl}
											resource={resource}
										/>
									);
								})}
							</div>
						</div>
					)}
				</div>

				{/* Separator line — not for the last section at this level */}
				{!aside && hasNestedSections && !isLast && <div className="mt-4 border-t border-border" />}
			</div>
		</div>
	);
}

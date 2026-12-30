import React, { useMemo } from 'react';
import { SerializedTable } from '@maxal_studio/kratosjs';
import { Plus } from 'lucide-react';
import { TableRenderer } from '../../../TableRenderer';
import { SerializedRelation } from '../../../types';
import { LoadError } from '../../ui/LoadError';
import { Spinner } from '../../ui/Spinner';
import { PillButton } from '../../ui/PillButton';
import { translate } from '../../../i18n/activeLocale';

export interface RelationPanelProps {
	relation: SerializedRelation;
	schema: SerializedTable | undefined;
	/** Why the table could not be loaded */
	error?: string;
	onRetry: () => void;
	apiBaseUrl?: string;
	parentResourceSlug: string;
	parentRecordId: string;
	refreshKey: number;
	depth: number;
	onCloseAll?: () => void;
	onAddRelation: (relation: SerializedRelation) => void;
}

/**
 * One relation tab's content: the "Add" button plus the nested relation table.
 */
export function RelationPanel({
	relation,
	schema,
	error,
	onRetry,
	apiBaseUrl,
	parentResourceSlug,
	parentRecordId,
	refreshKey,
	depth,
	onCloseAll,
	onAddRelation,
}: RelationPanelProps) {
	const { readOnly } = relation;
	// (a stable schema: another one resets the table's filters)
	const shownSchema = useMemo(
		() => (schema && relation.headerActions === false ? { ...schema, headerActions: [] } : schema),
		[schema, relation.headerActions],
	);

	if (error) return <LoadError message={error} onRetry={onRetry} />;
	if (!shownSchema) {
		return (
			<div className="flex justify-center py-8">
				<Spinner label={translate('core:common.loading_ellipsis')} />
			</div>
		);
	}

	const relatedApiUrl = relation.resourceApiUrl || `${apiBaseUrl}/${relation.resourceSlug}`;

	return (
		<div className="space-y-3">
			{Boolean(shownSchema.canCreate) && !readOnly && (
				<div className="flex justify-end">
					<PillButton
						variant="primary"
						onClick={() => onAddRelation(relation)}
						icon={<Plus className="h-4 w-4" />}>
						{translate('core:relation.add', { label: relation.label })}
					</PillButton>
				</div>
			)}

			<TableRenderer
				isResource={true}
				key={`${relation.name}-${refreshKey}`}
				schema={shownSchema}
				apiUrl={`${apiBaseUrl}/${parentResourceSlug}/${encodeURIComponent(parentRecordId)}/relations/${relation.name}`}
				apiBaseUrl={apiBaseUrl}
				relatedResourceSlug={relation.resourceSlug}
				relatedResourceApiUrl={relatedApiUrl}
				// (the button above creates: it knows the parent record)
				canCreate={false}
				canEdit={!readOnly && (shownSchema.canEdit as boolean)}
				canDelete={!readOnly && (shownSchema.canDelete as boolean)}
				canView={shownSchema.canView as boolean}
				initialTab={relation.tab}
				depth={depth + 1}
				onCloseAll={onCloseAll}
			/>
		</div>
	);
}

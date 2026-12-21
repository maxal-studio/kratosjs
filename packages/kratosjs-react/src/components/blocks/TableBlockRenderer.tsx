import React, { useEffect, useState } from 'react';
import { TableRenderer } from '../../TableRenderer';
import { getTableSchema } from '../../api/resourceApi';
import { translate } from '../../i18n/activeLocale';

export interface TableBlockRendererProps {
	block: any;
	apiBaseUrl?: string;
}

/**
 * A table block: a resource's own table (`TableBlock.forResource(slug)`: schema, rows and
 * row actions from the resource's endpoints, optionally limited to `recordIds`), or a table
 * with its own data URL.
 */
export function TableBlockRenderer({ block, apiBaseUrl }: TableBlockRendererProps) {
	if (block.resource && apiBaseUrl) {
		return <ResourceTableBlock block={block} apiBaseUrl={apiBaseUrl} />;
	}

	const dataUrl = block.dataUrl
		? apiBaseUrl
			? `${apiBaseUrl}/${block.dataUrl}`
			: block.dataUrl
		: apiBaseUrl
			? `${apiBaseUrl}/custom/list`
			: undefined;

	return (
		<>
			{dataUrl && (
				<TableRenderer
					isResource={false}
					schema={block.table}
					apiUrl={dataUrl}
					apiBaseUrl={apiBaseUrl}
					onCreateClick={undefined}
					canCreate={false}
				/>
			)}
		</>
	);
}

function ResourceTableBlock({ block, apiBaseUrl }: { block: any; apiBaseUrl: string }) {
	const [schema, setSchema] = useState<any>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;
		setSchema(null);
		setError(null);
		getTableSchema(apiBaseUrl, block.resource)
			.then(result => {
				if (!cancelled) setSchema(result);
			})
			.catch(err => {
				if (!cancelled) setError(err?.message || translate('core:error.load_schema'));
			});
		return () => {
			cancelled = true;
		};
	}, [apiBaseUrl, block.resource]);

	if (error) {
		return <div className="mb-4 rounded border border-red-200 bg-red-50 p-3 text-red-700">{error}</div>;
	}
	if (!schema) return null;

	const fixedFilters = Array.isArray(block.recordIds) ? { [block.recordKey || 'id']: block.recordIds } : undefined;

	return (
		<TableRenderer
			isResource
			schema={schema}
			apiUrl={`${apiBaseUrl}/${block.resource}`}
			apiBaseUrl={apiBaseUrl}
			fixedFilters={fixedFilters}
			canCreate={false}
			canEdit={schema.canEdit !== false}
			canDelete={schema.canDelete !== false}
			canView={schema.canView !== false}
		/>
	);
}

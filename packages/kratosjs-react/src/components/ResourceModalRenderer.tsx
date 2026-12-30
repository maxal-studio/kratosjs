import React, { useState, useEffect, memo } from 'react';
import { ViewModal } from './ViewModal';
import { ResourceFormModal } from './modals/ResourceFormModal';
import { ModalDrawer } from './ModalDrawer';
import { LoadError } from './ui/LoadError';
import { Spinner } from './ui/Spinner';
import { usePanelMetadata } from '../contexts/PanelMetadataContext';
import { translate } from '../i18n/activeLocale';
import { fetchSchema } from '../api/schemaCache';
import { SerializedForm } from '@maxal_studio/kratosjs';
import { ModalState } from '../contexts/ResourceModalContext';
import { useTableRefresh } from '../contexts/TableRefreshContext';
import { recordPath } from '../utils/modalUrl';

interface ResourceModalRendererProps {
	modal: ModalState;
	apiBaseUrl: string;
	onClose: () => void;
	onCloseAll: () => void;
}

/**
 * Renders a single modal from the modal stack
 * Handles fetching form schema and rendering the appropriate modal component
 * Memoized to prevent unnecessary re-renders
 */
const ResourceModalRendererComponent = ({ modal, apiBaseUrl, onClose, onCloseAll }: ResourceModalRendererProps) => {
	const [formSchema, setFormSchema] = useState<SerializedForm | null>(null);
	const [resourceName, setResourceName] = useState<string>('');
	const [error, setError] = useState<string | null>(null);
	const [attempt, setAttempt] = useState(0);
	const { refreshTable } = useTableRefresh();
	const { getResourceLabel } = usePanelMetadata();

	// Fetch form schema when modal opens
	useEffect(() => {
		let cancelled = false;
		const fetchFormSchema = async () => {
			setError(null);
			try {
				const data = await fetchSchema(apiBaseUrl, modal.resource, 'form');
				if (cancelled) return;
				// API returns 'schema' not 'formSchema'
				setFormSchema({
					...data.schema,
					canCreate: data.canCreate,
					canEdit: data.canEdit,
					canDelete: data.canDelete,
					canView: data.canView,
				});
				setResourceName(data.resource || data.resourceName || modal.resource);
			} catch (error) {
				if (!cancelled) setError(error instanceof Error ? error.message : String(error));
			}
		};

		fetchFormSchema();
		return () => {
			cancelled = true;
		};
	}, [modal.resource, modal.recordId, modal.mode, apiBaseUrl, attempt]);

	if (!formSchema) {
		// (an action's drawer is drawn by the table or record it belongs to)
		if (modal.mode === 'action') return null;
		return (
			<ModalDrawer
				isOpen
				onClose={onClose}
				onCloseAll={onCloseAll}
				depth={modal.depth}
				title={getResourceLabel(modal.resource) || modal.resource}>
				{error ? (
					<LoadError message={error} onRetry={() => setAttempt(count => count + 1)} />
				) : (
					<div className="flex items-center justify-center py-12">
						<Spinner size="lg" label={translate('core:common.loading_ellipsis')} />
					</div>
				)}
			</ModalDrawer>
		);
	}

	// The form closes itself after this (`onClose`): closing here too would close the view below it
	const handleSuccess = () => refreshTable(modal.resource);

	// Render appropriate modal based on mode
	if (modal.mode === 'view') {
		return (
			<ViewModal
				isOpen={true}
				onClose={onClose}
				recordId={modal.recordId!}
				formSchema={formSchema.view ? { ...formSchema, ...formSchema.view } : formSchema}
				apiBaseUrl={apiBaseUrl}
				resourceSlug={modal.resource}
				resourceName={resourceName}
				depth={modal.depth}
				onCloseAll={onCloseAll}
				onChanged={handleSuccess}
			/>
		);
	}

	if (modal.mode === 'edit') {
		return (
			<ResourceFormModal
				isOpen={true}
				onClose={onClose}
				mode="edit"
				recordId={modal.recordId!}
				formSchema={formSchema}
				apiBaseUrl={apiBaseUrl}
				resourceSlug={modal.resource}
				resourceName={resourceName}
				onSuccess={handleSuccess}
				depth={modal.depth}
				onCloseAll={onCloseAll}
				copyUrlPath={`${recordPath(modal.resource, modal.recordId)}/edit`}
			/>
		);
	}

	if (modal.mode === 'create') {
		return (
			<ResourceFormModal
				isOpen={true}
				onClose={onClose}
				mode="create"
				formSchema={formSchema}
				apiBaseUrl={apiBaseUrl}
				resourceSlug={modal.resource}
				resourceName={resourceName}
				onSuccess={handleSuccess}
				depth={modal.depth}
				onCloseAll={onCloseAll}
			/>
		);
	}

	return null;
};

// Memoize to prevent unnecessary re-renders when other modals in stack change
export const ResourceModalRenderer = memo(ResourceModalRendererComponent, (prevProps, nextProps) => {
	// Only re-render if the modal itself changes
	return (
		prevProps.modal.resource === nextProps.modal.resource &&
		prevProps.modal.recordId === nextProps.modal.recordId &&
		prevProps.modal.mode === nextProps.modal.mode &&
		prevProps.modal.depth === nextProps.modal.depth &&
		prevProps.apiBaseUrl === nextProps.apiBaseUrl
	);
});

import React, { useState, useEffect, memo } from 'react';
import { ViewModal } from './ViewModal';
import { ResourceFormModal } from './modals/ResourceFormModal';
import { fetchSchema } from '../api/schemaCache';
import { SerializedForm } from '@maxal_studio/kratosjs';
import { ModalState } from '../contexts/ResourceModalContext';
import { useTableRefresh } from '../contexts/TableRefreshContext';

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
	const [loading, setLoading] = useState(false);
	const { refreshTable } = useTableRefresh();

	// Fetch form schema when modal opens
	useEffect(() => {
		const fetchFormSchema = async () => {
			setLoading(true);
			try {
				const data = await fetchSchema(apiBaseUrl, modal.resource, 'form');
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
				console.error('Error fetching form schema:', error);
				onClose(); // Close modal on error
			} finally {
				setLoading(false);
			}
		};

		fetchFormSchema();
	}, [modal.resource, modal.recordId, modal.mode, apiBaseUrl, onClose]);

	// Don't render until schema is loaded
	if (loading || !formSchema) {
		return null;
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
				formSchema={formSchema}
				apiBaseUrl={apiBaseUrl}
				resourceSlug={modal.resource}
				resourceName={resourceName}
				depth={modal.depth}
				onCloseAll={onCloseAll}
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
				copyUrlPath={`/${modal.resource}/${modal.recordId}/edit`}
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

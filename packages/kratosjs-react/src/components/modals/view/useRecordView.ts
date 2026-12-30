import { useEffect, useRef, useState } from 'react';
import { SerializedTable } from '@maxal_studio/kratosjs';
import { getRecord, getRelations, getTableSchema } from '../../../api/resourceApi';
import { SerializedRelation } from '../../../types';
import { useResourceModal } from '../../../contexts/ResourceModalContext';
import { translate } from '../../../i18n/activeLocale';

export interface RecordViewApi {
	recordData: any;
	recordTitle: string | undefined;
	/** The visible/disabled state of the record's conditional row actions (server-evaluated) */
	actionStates: Record<string, { visible?: boolean; disabled?: boolean }> | undefined;
	relations: SerializedRelation[];
	relationSchemas: Record<string, SerializedTable>;
	/** Why the list of relations could not be loaded */
	relationsError: string | null;
	/** Why a relation's table could not be loaded, by relation name */
	relationErrors: Record<string, string>;
	reloadRelations: () => Promise<void>;
	loading: boolean;
	error: string | null;
	/** Re-fetch only the record (after edits/actions) */
	refreshRecord: () => Promise<void>;
}

/**
 * Data layer of the view modal: loads the record, its relation metadata and
 * the relation table schemas, and refreshes the record whenever a
 * data-mutating modal (edit/create/action) above it closes.
 */
export function useRecordView(
	isOpen: boolean,
	apiBaseUrl: string | undefined,
	resourceSlug: string,
	recordId: string,
): RecordViewApi {
	const { modalStack } = useResourceModal();
	const [recordData, setRecordData] = useState<any>(null);
	const [recordTitle, setRecordTitle] = useState<string | undefined>(undefined);
	const [actionStates, setActionStates] = useState<RecordViewApi['actionStates']>(undefined);
	const [relations, setRelations] = useState<SerializedRelation[]>([]);
	const [relationSchemas, setRelationSchemas] = useState<Record<string, SerializedTable>>({});
	const [relationsError, setRelationsError] = useState<string | null>(null);
	const [relationErrors, setRelationErrors] = useState<Record<string, string>>({});
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const prevModalStackRef = useRef(modalStack);

	const fetchRecord = async () => {
		const result = await getRecord(apiBaseUrl!, resourceSlug, recordId, { actions: true });
		setRecordData(result.data);
		setRecordTitle(result.metadata?.recordTitle);
		setActionStates(result.metadata?.actions);
	};

	const refreshRecord = async () => {
		if (!isOpen || !recordId) return;
		setLoading(true);
		setError(null);
		try {
			await fetchRecord();
		} catch (err: any) {
			setError(err.message || translate('core:error.load_record'));
		} finally {
			setLoading(false);
		}
	};

	/** The relations and the schemas of their tables; each failure is kept to be shown in its place. */
	const loadRelations = async (isCurrent: () => boolean) => {
		setRelationsError(null);
		setRelationErrors({});
		try {
			const found: SerializedRelation[] = await getRelations(apiBaseUrl!, resourceSlug);
			if (!isCurrent()) return;
			setRelations(found);

			const schemas: Record<string, SerializedTable> = {};
			const errors: Record<string, string> = {};
			await Promise.all(
				found.map(async relation => {
					try {
						schemas[relation.name] = await getTableSchema(apiBaseUrl!, relation.resourceSlug);
					} catch (err: any) {
						errors[relation.name] = err?.message || translate('core:error.load_schema');
					}
				}),
			);
			if (!isCurrent()) return;
			setRelationSchemas(schemas);
			setRelationErrors(errors);
		} catch (err: any) {
			if (isCurrent()) setRelationsError(err?.message || translate('core:error.load_data'));
		}
	};

	// Initial load: the record and, at the same time, its relations
	const currentLoad = useRef(0);
	useEffect(() => {
		if (!isOpen) return;
		const load = ++currentLoad.current;
		const isCurrent = () => load === currentLoad.current;

		const fetchAll = async () => {
			setLoading(true);
			setError(null);
			const relationsLoaded = loadRelations(isCurrent);
			try {
				const record = await getRecord(apiBaseUrl!, resourceSlug, recordId, { actions: true });
				if (!isCurrent()) return;
				setRecordData(record.data);
				setRecordTitle(record.metadata?.recordTitle);
				setActionStates(record.metadata?.actions);
				await relationsLoaded;
			} catch (err: unknown) {
				if (isCurrent()) setError(err instanceof Error ? err.message : String(err));
			} finally {
				if (isCurrent()) setLoading(false);
			}
		};

		fetchAll();
		return () => {
			currentLoad.current++;
		};
	}, [isOpen, resourceSlug, recordId, apiBaseUrl]);

	// Refresh the record when a data-mutating modal above this one closes.
	// Closing a view modal is just navigation — no re-fetch needed.
	useEffect(() => {
		const prevStack = prevModalStackRef.current;
		prevModalStackRef.current = modalStack;

		if (modalStack.length < prevStack.length) {
			const closedModal = prevStack[prevStack.length - 1];
			if (closedModal && closedModal.mode !== 'view') {
				refreshRecord();
			}
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [modalStack]);

	// Reset when closed
	useEffect(() => {
		if (!isOpen) {
			setRecordData(null);
			setRecordTitle(undefined);
			setActionStates(undefined);
			setRelations([]);
			setRelationSchemas({});
		}
	}, [isOpen]);

	return {
		recordData,
		recordTitle,
		actionStates,
		relations,
		relationSchemas,
		relationsError,
		relationErrors,
		reloadRelations: () => {
			const load = currentLoad.current;
			return loadRelations(() => load === currentLoad.current);
		},
		loading,
		error,
		refreshRecord,
	};
}

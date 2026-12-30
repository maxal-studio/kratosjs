import React from 'react';
import { SerializedColumn } from '@maxal_studio/kratosjs';
import { executeSerializedFunction } from '../../runtime/serializedFunctions';
import { useResourceModal } from '../../contexts/ResourceModalContext';
import { currentUrl, useOpenPage } from '../../navigation/leaveDrawers';
import { buildModalPath } from '../../utils/modalUrl';
import { withPanelBase } from '../../utils/panelPath';

interface DeeplinkWrapperProps {
	column: SerializedColumn;
	record: Record<string, any>;
	value: any;
	children: React.ReactNode;
	className?: string;
}

type Deeplink = NonNullable<SerializedColumn['deeplink']>;
type Target = { path: string; record?: { resource: string; id: string; mode: 'view' | 'edit' } };

/** The linked record's id in a row: the server sends it apart from the columns (`__links`). */
function idFromField(field: string, columnName: string, record: Record<string, any>): string | undefined {
	if (record.__links) return record.__links[columnName];
	// The rows of an app's own endpoint have no `__links`
	const id = field.split('.').reduce<any>((value, name) => value?.[name], record);
	return ['string', 'number'].includes(typeof id) && id !== '' ? String(id) : undefined;
}

/** Where a cell leads, or undefined when this row has nothing to open. */
function targetOf(deeplink: Deeplink, column: SerializedColumn, record: any, value: any): Target | undefined {
	const { resource, page } = deeplink;
	if (!resource) return page ? { path: `/page/${page}` } : undefined;
	if (deeplink.tab !== undefined) return { path: `/${resource}?tab=${encodeURIComponent(deeplink.tab)}` };

	let id: unknown;
	if (deeplink.idField) {
		id = idFromField(deeplink.idField, column.name, record);
		if (id === undefined) return undefined;
	} else if (deeplink.id) {
		id = deeplink.id;
	} else if (deeplink.idFn) {
		try {
			id = executeSerializedFunction(deeplink.idFn, value, record);
		} catch (error) {
			console.error('Error handling deeplink:', error);
			return undefined;
		}
	}
	if (!id) return { path: `/${resource}` };

	const linked = { resource, id: String(id), mode: deeplink.edit ? ('edit' as const) : ('view' as const) };
	const path = buildModalPath({ resource, recordId: linked.id, mode: linked.mode, depth: 0 });
	return { path: path ?? `/${resource}`, record: linked };
}

/**
 * A cell that leads to a record, a list or a page (`deeplink()`). A real link, so it can be opened
 * in another browser tab and copied; a plain click stays in the panel.
 */
export function DeeplinkWrapper({ column, record, value, children, className = '' }: DeeplinkWrapperProps) {
	const { openModal } = useResourceModal();
	const openPage = useOpenPage();

	const target = column.deeplink && targetOf(column.deeplink, column, record, value);
	if (!target) return className ? <span className={className}>{children}</span> : <>{children}</>;

	const handleClick = (e: React.MouseEvent) => {
		e.stopPropagation();
		// Another tab or window, a download: the browser's own
		if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
		e.preventDefault();
		if (target.record) {
			// Opened above this page: useModalUrlSync writes the address, and closing the record
			// brings the one of now back (see restorePageUrl)
			const { resource, id, mode } = target.record;
			openModal(resource, mode, id, undefined, undefined, currentUrl());
		} else {
			openPage(target.path);
		}
	};

	return (
		<a
			href={withPanelBase(target.path)}
			onClick={handleClick}
			className={`cursor-pointer text-accent-text hover:underline ${className}`.trim()}>
			{children}
		</a>
	);
}

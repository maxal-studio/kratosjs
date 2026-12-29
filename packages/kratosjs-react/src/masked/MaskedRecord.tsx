import React, { createContext, useContext } from 'react';
import type { SerializedForm } from '@maxal_studio/kratosjs';

/** Where a masked value is revealed: the panel API and the resource that shows it. */
export interface MaskedResource {
	apiBaseUrl?: string;
	resource?: string;
	/** The record on screen (a form or the record view; a table row passes its own key). */
	recordId?: string | number;
}

const MaskedRecordContext = createContext<MaskedResource>({});

/** Tells the masked values inside where to ask for the value. */
export function MaskedRecordProvider({
	children,
	apiBaseUrl,
	resource,
	recordId,
}: React.PropsWithChildren<MaskedResource>) {
	const value = React.useMemo(() => ({ apiBaseUrl, resource, recordId }), [apiBaseUrl, resource, recordId]);
	return <MaskedRecordContext.Provider value={value}>{children}</MaskedRecordContext.Provider>;
}

export const useMaskedRecord = (): MaskedResource => useContext(MaskedRecordContext);

/** What a schema says about a masked column or field (`static maskedFields`). */
export type MaskedFlag = true | { reveal: { ttl: number; form?: SerializedForm } };

/** Whether a value is a mask of the server (an empty value is not masked). */
export const isMask = (value: unknown): value is string => typeof value === 'string' && value.includes('••');

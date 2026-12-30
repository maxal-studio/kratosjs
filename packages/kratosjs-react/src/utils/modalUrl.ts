import { ModalState } from '../contexts/ResourceModalContext';

/** The page of a record. Its key can hold any character. */
export const recordPath = (resource: string, id: unknown) => `/${resource}/${encodeURIComponent(String(id))}`;

/** A record's key as it stands in an address. */
export function keyInPath(part: string): string {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}

/**
 * Maps a modal to the browser URL path that represents it, so the address bar can
 * stay in sync with the modal stack for bookmarking/deep-linking.
 *
 * Returns `null` for modals that have no routable URL (action modals, or a view/edit
 * modal that is somehow missing its record id). Callers should leave the URL untouched
 * in that case — the parent modal's URL keeps showing.
 *
 * These paths are the inverse of the URL parsing in `ResourceListPage`'s deep-link effect.
 */
export function buildModalPath(modal: ModalState): string | null {
	const hasRecord = modal.recordId !== undefined && modal.recordId !== null && modal.recordId !== '';
	switch (modal.mode) {
		case 'create':
			return `/${modal.resource}/create`;
		case 'view':
			return hasRecord ? recordPath(modal.resource, modal.recordId) : null;
		case 'edit':
			return hasRecord ? `${recordPath(modal.resource, modal.recordId)}/edit` : null;
		case 'action':
		default:
			return null;
	}
}

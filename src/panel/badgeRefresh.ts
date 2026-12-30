import type { KratosReply } from '../http/types';

/** A slug that can stand in a header's list. */
const listable = (slug: string) => slug === '*' || /^[A-Za-z0-9._~-]+$/.test(slug);

/**
 * Tell the page after a write which navigation badges to ask for again: every one, or with
 * `only` those that changed. The changed ones (`*`: all) are then computed again, not taken
 * from a cache: the page's next request may reach another server process.
 */
export function refreshBadges(reply: KratosReply, changed: string[], only = false): void {
	const slugs = [...new Set(changed)].filter(listable);
	reply.header('X-KratosJs-Refresh-Badges', only ? 'changed' : 'true');
	if (slugs.length > 0) reply.header('X-KratosJs-Changed-Badges', slugs.join(','));
}

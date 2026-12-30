import { Block } from './blocks/Block';
import { getRequestContext } from './RequestContextStorage';
import type { NavigationBadge } from './panel/types';

export interface SerializedPage {
	slug: string;
	label: string;
	icon?: string;
	navigationGroup?: string;
	navigationSort?: number;
	blocks: any[]; // SerializedBlock[]
}

/**
 * Base Page class for custom pages
 * Pages can contain blocks (widgets, forms, tables, tabs) to create custom views
 *
 * @example
 * ```typescript
 * export class DashboardPage extends Page {
 *     static slug = 'dashboard';
 *     static label = 'Dashboard';
 *     static icon = 'LayoutDashboard';
 *     static navigationGroup = 'Main';
 *     static navigationSort = 1;
 *
 *     static blocks() {
 *         const context = this.getContext();
 *         // Access context?.user, context?.query, etc.
 *         return [
 *             WidgetBlock.make(userWidget),
 *             FormBlock.make(formSchema),
 *         ];
 *     }
 * }
 * ```
 */
export abstract class Page {
	/**
	 * URL slug for the page (e.g., 'dashboard', 'profile')
	 * Used in API routes: /api/pages/{slug}
	 */
	static slug: string;

	/**
	 * Display label for the page
	 */
	static label: string;

	/**
	 * Icon for the page (Lucide icon name)
	 */
	static icon?: string;

	/**
	 * Navigation group for organizing pages in the sidebar
	 */
	static navigationGroup?: string;

	/**
	 * Sort order within the navigation group
	 */
	static navigationSort?: number;

	/**
	 * Extra words the search at the top of the admin finds this entry by, besides its label
	 * and group: what people may call it. A getter is read for each request, so `t()` works.
	 */
	static navigationKeywords?: string[];

	/**
	 * Hide from navigation
	 */
	static hidden?: boolean;

	/**
	 * Exclude from route registration
	 * When true, the page will not have routes registered in the React app
	 * This is different from hidden, which hides from navigation but still allows direct URL access
	 */
	static excluded?: boolean;

	/**
	 * Optional: return a badge for the page in the navigation (e.g. count or label and color).
	 * Override in subclasses; used by GET /meta/badges.
	 * Request context (e.g. user) is available via getRequestContext() from RequestContextStorage.
	 * Return { value, color? } where color is e.g. 'blue', 'green', 'red', 'yellow', 'gray' or a CSS color.
	 */
	static getNavigationBadge?(): Promise<NavigationBadge | null | undefined>;

	/**
	 * Optional: keep this page's navigation badge for this many seconds (per user and
	 * locale) instead of computing it on every `/meta/badges` request.
	 */
	static navigationBadgeTtl?: number;

	/**
	 * Get the current request context (user, query, body, headers, etc.).
	 * Use this inside blocks() to access request data.
	 */
	static getContext() {
		return getRequestContext();
	}

	/**
	 * Define the blocks for this page
	 * Override this method in your page class.
	 * Use this.getContext() inside to get the current request context.
	 */
	static async blocks(): Promise<Block[]> {
		return [];
	}

	/**
	 * Serialize page to JSON
	 */
	static async toJSON(): Promise<SerializedPage> {
		return (await this.toJSONWithBlocks()).page;
	}

	/**
	 * @internal The page JSON and the block instances it was made from (one `blocks()` call):
	 * the page answer runs the widgets of page-own widget blocks from the instances.
	 */
	static async toJSONWithBlocks(): Promise<{ page: SerializedPage; blocks: Block[] }> {
		const blocks = await this.blocks();
		return {
			blocks,
			page: {
				slug: this.slug,
				label: this.label,
				icon: this.icon,
				navigationGroup: this.navigationGroup,
				navigationSort: this.navigationSort,
				blocks: blocks.map(block => block.toJSON()),
			},
		};
	}
}

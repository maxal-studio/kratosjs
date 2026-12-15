import { ForbiddenError, NotFoundError } from '../../http/HttpError';
import { handleError, sendError } from '../../http/errors';
import type { KratosRequest, KratosReply } from '../../http/types';
import type { Panel } from '../../Panel';
import { t } from '../../i18n/serverT';
import type { Widget } from '../../widgets/Widget';
import type { RegisteredResource } from '../types';
import { getLogger } from '../../http/logger';

/**
 * Page endpoint: returns the serialized page definition with executed widget data.
 */
export class PageController {
	constructor(private panel: Panel) {}

	/**
	 * Handle page data request
	 */
	async handlePageData(req: KratosRequest, reply: KratosReply): Promise<void> {
		try {
			const pageSlug = req.params.page as string;
			const PageClass = this.panel.getPages().get(pageSlug);

			if (!PageClass) {
				sendError(reply, new NotFoundError(t('core:page.not_found', { slug: pageSlug })));
				return;
			}

			// Check page access if hook is registered
			if (this.panel.hooks.pageAccessCheck) {
				const hasAccess = await this.panel.hooks.pageAccessCheck(pageSlug, req.authUser);
				if (!hasAccess) {
					sendError(reply, new ForbiddenError(t('core:page.access_denied')));
					return;
				}
			}

			// Serialize page (blocks() can use Page.getContext() inside)
			let pageData = await PageClass.toJSON();

			// Filter page blocks if hook is registered
			if (this.panel.hooks.pageBlocksFilter && pageData.blocks) {
				pageData = {
					...pageData,
					blocks: await this.panel.hooks.pageBlocksFilter(pageData.blocks, pageSlug, req.authUser),
				};
			}

			// Collect widget execution promises
			const widgetPromises: Array<Promise<{ name: string; data: any }>> = [];

			// The resource defining each widget name: every resource's widgets() runs at most
			// once for the whole page (not once per widget block), the first resource wins
			let widgetIndex: Map<string, { widget: Widget; registered: RegisteredResource }> | undefined;
			const findWidget = (name: string) => {
				if (!widgetIndex) {
					widgetIndex = new Map();
					for (const [, registered] of this.panel.getResources()) {
						for (const [widgetName, widget] of this.panel.buildResourceWidgets(registered)) {
							if (!widgetIndex.has(widgetName)) widgetIndex.set(widgetName, { widget, registered });
						}
					}
				}
				return widgetIndex.get(name);
			};

			const collectWidgets = (blocks: any[]): void => {
				for (const block of blocks) {
					if (block.type === 'widget' && block.widget) {
						const found = findWidget(block.widget.name);
						if (found) {
							widgetPromises.push(
								found.widget
									.execute(this.panel.getEm(), found.registered.resourceClass.entity)
									.then(data => ({ name: block.widget.name, data }))
									.catch((error: any) => {
										getLogger().error(`Error rendering widget data for ${block.widget.name}`, {
											error,
										});
										return { name: block.widget.name, data: null };
									}),
							);
						} else {
							getLogger().warn(`Widget "${block.widget.name}" not found in any resource`);
							widgetPromises.push(Promise.resolve({ name: block.widget.name, data: null }));
						}
					} else if (block.type === 'tabs' && block.tabs) {
						// Recursively collect widgets from tabs
						for (const tab of block.tabs) {
							if (tab.blocks) {
								collectWidgets(tab.blocks);
							}
						}
					}
				}
			};

			// Collect all widgets from blocks
			collectWidgets(pageData.blocks);

			// Execute all widgets in parallel
			const widgetResults = await Promise.all(widgetPromises);

			// Build widget data object
			const widgetData: Record<string, any> = {};
			for (const result of widgetResults) {
				widgetData[result.name] = result.data;
			}

			// Return page data with widget data
			reply.json({
				page: pageData,
				widgetData: Object.keys(widgetData).length > 0 ? widgetData : undefined,
			});
		} catch (error: any) {
			handleError(reply, error);
		}
	}
}

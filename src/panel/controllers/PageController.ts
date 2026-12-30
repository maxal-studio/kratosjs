import { ForbiddenError, NotFoundError } from '../../http/HttpError';
import { handleError, sendError } from '../../http/errors';
import type { KratosRequest, KratosReply } from '../../http/types';
import type { Panel } from '../../Panel';
import type { Page } from '../../Page';
import type { Block } from '../../blocks/Block';
import { FormBlock } from '../../blocks/FormBlock';
import { WidgetBlock } from '../../blocks/WidgetBlock';
import { t } from '../../i18n/serverT';
import type { Widget } from '../../widgets/Widget';
import type { RegisteredResource } from '../types';
import type { AuthUser } from '../../auth/types';
import { getLogger } from '../../http/logger';
import { SchemaValidator } from '../../validators/SchemaValidator';
import { resolveFormOptions } from '../../formbuilder/perRequestOptions';
import { optionsContextOf } from '../perRequestOptions';
import { getRequestContext } from '../../RequestContextStorage';
import { checkOperationAccess } from '../access';
import { visibleTable } from '../visibleTable';
import { withFollowableLinks } from '../cellLinks';

/**
 * Page endpoints: the serialized page definition with executed widget data
 * (`GET /pages/:page`), and form block submits (`POST /pages/:page/blocks/:block/submit`).
 */
export class PageController {
	constructor(private panel: Panel) {}

	/**
	 * Handle page data request
	 */
	async handlePageData(req: KratosRequest, reply: KratosReply): Promise<void> {
		try {
			const pageSlug = req.params.page as string;
			const PageClass = await this.openPage(pageSlug, req.authUser, reply);
			if (!PageClass) return;

			// Serialize page (blocks() can use Page.getContext() inside)
			const { page: serialized, blocks: instances } = await PageClass.toJSONWithBlocks();
			let pageData = serialized;
			assertUniqueFormBlockNames(pageData.blocks ?? [], pageSlug);

			// Filter page blocks if hook is registered
			if (this.panel.hooks.pageBlocksFilter && pageData.blocks) {
				pageData = {
					...pageData,
					blocks: await this.panel.hooks.pageBlocksFilter(pageData.blocks, pageSlug, req.authUser),
				};
			}

			// Form blocks with onSubmit post to their core route
			const blocks = withSubmitUrls(pageData.blocks ?? [], pageSlug);
			const { blocks: shown, widgetData } = await this.withWidgetData(
				blocks,
				req.authUser,
				pageOwnWidgets(instances),
			);

			reply.json({
				page: { ...pageData, blocks: shown },
				widgetData: Object.keys(widgetData).length > 0 ? widgetData : undefined,
			});
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/**
	 * `POST /pages/:page/blocks/:block/submit`: run a form block's `onSubmit` with the data
	 * validated by its form. The page's access check applies, and the block must still be on
	 * the page after `pageBlocksFilter`. Answers `{ message, redirect?, blocks?, widgetData? }`.
	 */
	async handleBlockSubmit(req: KratosRequest, reply: KratosReply): Promise<void> {
		try {
			const pageSlug = req.params.page as string;
			const blockName = req.params.block as string;
			const PageClass = await this.openPage(pageSlug, req.authUser, reply);
			if (!PageClass) return;

			const instances = await PageClass.blocks();
			assertUniqueFormBlockNames(
				instances.map(b => b.toJSON()),
				pageSlug,
			);
			const block = findFormBlock(instances, blockName);
			const notFound = () =>
				sendError(reply, new NotFoundError(t('core:page.block_not_found', { block: blockName })));
			const handler = block?.getSubmitHandler();
			if (!block || !handler) {
				notFound();
				return;
			}

			// A block a plugin removed from this user's page cannot be submitted either
			if (this.panel.hooks.pageBlocksFilter) {
				const shown = await this.panel.hooks.pageBlocksFilter(
					instances.map(b => b.toJSON()),
					pageSlug,
					req.authUser,
				);
				if (!hasFormBlockNamed(shown, blockName)) {
					notFound();
					return;
				}
			}

			// The block's form validates the data (per-request select options resolved first);
			// only the form's own fields reach the handler
			const form = (await resolveFormOptions(block.getFormBuilder(), block.getForm(), optionsContextOf(req)))!;
			const data = SchemaValidator.validateCreate(form, isPlainObject(req.body) ? req.body : {});

			const result =
				(await handler({
					data,
					user: req.authUser,
					request: req,
					get em() {
						return getRequestContext()?.em;
					},
				})) ?? {};

			let resultBlocks: any[] | undefined;
			let widgetData: Record<string, any> = {};
			if (Array.isArray(result.blocks) && result.blocks.length > 0) {
				let serialized = result.blocks.map(b => b.toJSON());
				if (this.panel.hooks.pageBlocksFilter) {
					serialized = await this.panel.hooks.pageBlocksFilter(serialized, pageSlug, req.authUser);
				}
				const withData = await this.withWidgetData(
					withSubmitUrls(serialized, pageSlug),
					req.authUser,
					pageOwnWidgets(result.blocks),
				);
				resultBlocks = withData.blocks;
				widgetData = withData.widgetData;
			}

			reply.json({
				message: result.message ?? t('core:page.form_submitted'),
				...(result.redirect ? { redirect: result.redirect } : {}),
				...(resultBlocks ? { blocks: resultBlocks } : {}),
				...(Object.keys(widgetData).length > 0 ? { widgetData } : {}),
			});
		} catch (error: any) {
			handleError(reply, error);
		}
	}

	/** The page class, or a 404/403 answer (and `undefined`). */
	private async openPage(
		pageSlug: string,
		user: AuthUser | undefined,
		reply: KratosReply,
	): Promise<typeof Page | undefined> {
		const PageClass = this.panel.getPages().get(pageSlug);
		if (!PageClass) {
			sendError(reply, new NotFoundError(t('core:page.not_found', { slug: pageSlug })));
			return undefined;
		}
		if (this.panel.hooks.pageAccessCheck) {
			const hasAccess = await this.panel.hooks.pageAccessCheck(pageSlug, user);
			if (!hasAccess) {
				sendError(reply, new ForbiddenError(t('core:page.access_denied')));
				return undefined;
			}
		}
		return PageClass;
	}

	/**
	 * Run the widgets of serialized blocks (tabs included). Each widget's data comes from
	 * the resource widget of the same name (every resource's widgets() runs at most once,
	 * the first resource wins); a colour function of that widget is resolved with the data
	 * onto the block. A widget block of a resource the user cannot read, or whose table
	 * hides the widget from the user (`tableSchemaFilter`), is left out, as in the resource
	 * widgets answer. A name no resource defines runs the block's own widget (`pageWidgets`,
	 * from the block instances) with no entity: it has no owning resource, so page access
	 * (`pageAccessCheck`, `pageBlocksFilter`) is its only guard. The render function's own
	 * query is not scoped (no `scope` hooks): it gets the EntityManager and must scope what
	 * it counts itself.
	 */
	private async withWidgetData(
		blocks: any[],
		user: AuthUser | undefined,
		pageWidgets: Map<string, Widget> = new Map(),
	): Promise<{ blocks: any[]; widgetData: Record<string, any> }> {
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

		// Per resource: the widget names this user may see (read access, then the table's
		// widgets after the panel's tableSchemaFilter), computed once per answer
		const allowedByResource = new Map<RegisteredResource, Promise<Set<string>>>();
		const allowedNames = (registered: RegisteredResource): Promise<Set<string>> => {
			let allowed = allowedByResource.get(registered);
			if (!allowed) {
				allowed = this.widgetsShownTo(registered, user);
				allowedByResource.set(registered, allowed);
			}
			return allowed;
		};
		const shown = async (name: string): Promise<boolean> => {
			const found = findWidget(name);
			// A widget no resource defines has no data to leak (null, as before)
			return !found || (await allowedNames(found.registered)).has(name);
		};

		const runs = new Map<string, Promise<any>>();
		const run = (name: string): Promise<any> => {
			if (!runs.has(name)) {
				const found = findWidget(name);
				const own = found ? undefined : pageWidgets.get(name);
				const failed = (error: any) => {
					getLogger().error(`Error rendering widget data for ${name}`, { error });
					return null;
				};
				runs.set(
					name,
					found
						? found.widget.execute(this.panel.getEm(), found.registered.resourceClass.entity).catch(failed)
						: own
							? Promise.resolve()
									.then(() => own.execute(this.panel.getEm(), undefined as any))
									.catch(failed)
							: (getLogger().warn(`Widget "${name}" not found in any resource or page block`),
								Promise.resolve(null)),
				);
			}
			return runs.get(name)!;
		};

		const widgetData: Record<string, any> = {};
		const hidden = Symbol('hidden');
		const visit = async (list: any[]): Promise<any[]> =>
			(
				await Promise.all(
					list.map(async block => {
						if (block?.type === 'widget' && block.widget?.name) {
							const name = block.widget.name as string;
							if (!(await shown(name))) return hidden;
							const data = await run(name);
							widgetData[name] = data;
							const color = (findWidget(name)?.widget ?? pageWidgets.get(name))?.resolveColor(data, {
								name,
								user,
							});
							return color !== undefined ? { ...block, widget: { ...block.widget, color } } : block;
						}
						// (a block of a resource loads the resource's table schema)
						if (block?.type === 'table' && block.table) {
							return { ...block, table: await withFollowableLinks(this.panel, block.table, user) };
						}
						if (block?.type === 'tabs' && Array.isArray(block.tabs)) {
							return {
								...block,
								tabs: await Promise.all(
									block.tabs.map(async (tab: any) =>
										Array.isArray(tab.blocks) ? { ...tab, blocks: await visit(tab.blocks) } : tab,
									),
								),
							};
						}
						return block;
					}),
				)
			).filter(block => block !== hidden);

		return { blocks: await visit(blocks), widgetData };
	}

	/** The names of a resource's widgets this user may see (none without read access). */
	private async widgetsShownTo(registered: RegisteredResource, user: AuthUser | undefined): Promise<Set<string>> {
		const access = await checkOperationAccess(this.panel, registered, 'read', user);
		if (!access.allowed) return new Set();
		const widgets = this.panel.buildResourceWidgets(registered);
		if (!this.panel.hooks.tableSchemaFilter) return new Set(widgets.keys());
		const resourceInstance = this.panel.createResourceInstance(registered);
		const withWidgets: any = {
			...resourceInstance.getTableSchema(),
			widgets: Array.from(widgets.values()).map(widget => widget.toJSON()),
		};
		const visible: any = await visibleTable(this.panel, registered, withWidgets, user);
		return new Set(
			((visible?.widgets ?? []) as any[])
				.map(widget => widget?.name)
				.filter((name): name is string => typeof name === 'string' && widgets.has(name)),
		);
	}
}

/** The form block with an `onSubmit` of that name among blocks (tabs included). */
function findFormBlock(blocks: Block[], name: string): FormBlock | undefined {
	for (const block of blocks) {
		if (block instanceof FormBlock && block.getName() === name && block.getSubmitHandler()) return block;
		const nested = findFormBlock(block.getChildBlocks(), name);
		if (nested) return nested;
	}
	return undefined;
}

/**
 * Form blocks with an `onSubmit` must have names unique on their page: the submit route
 * finds the block by name, and the `pageBlocksFilter` check must be about that block.
 */
function assertUniqueFormBlockNames(blocks: any[], pageSlug: string): void {
	const seen = new Set<string>();
	const walk = (list: any[]) => {
		for (const block of list) {
			if (block?.type === 'form' && block.handlesSubmit && typeof block.name === 'string') {
				if (seen.has(block.name)) {
					throw new Error(
						`[kratosjs] page "${pageSlug}": two form blocks are named "${block.name}"; a FormBlock with onSubmit needs a name unique on its page`,
					);
				}
				seen.add(block.name);
			}
			if (block?.type === 'tabs' && Array.isArray(block.tabs)) {
				for (const tab of block.tabs) if (Array.isArray(tab?.blocks)) walk(tab.blocks);
			}
		}
	};
	walk(blocks);
}

/** Whether serialized blocks (tabs included) hold a form block of that name. */
function hasFormBlockNamed(blocks: any[], name: string): boolean {
	return blocks.some(
		block =>
			(block?.type === 'form' && block.handlesSubmit === true && block.name === name) ||
			(block?.type === 'tabs' &&
				Array.isArray(block.tabs) &&
				block.tabs.some((tab: any) => Array.isArray(tab.blocks) && hasFormBlockNamed(tab.blocks, name))),
	);
}

/** Point form blocks with an `onSubmit` (and no own submit URL) at their core route. */
function withSubmitUrls(blocks: any[], pageSlug: string): any[] {
	return blocks.map(block => {
		if (block?.type === 'form' && block.handlesSubmit && block.name && !block.submitUrl) {
			return {
				...block,
				submitUrl: `pages/${encodeURIComponent(pageSlug)}/blocks/${encodeURIComponent(block.name)}/submit`,
			};
		}
		if (block?.type === 'tabs' && Array.isArray(block.tabs)) {
			return {
				...block,
				tabs: block.tabs.map((tab: any) =>
					Array.isArray(tab.blocks) ? { ...tab, blocks: withSubmitUrls(tab.blocks, pageSlug) } : tab,
				),
			};
		}
		return block;
	});
}

function isPlainObject(value: unknown): value is Record<string, any> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The widgets of a page's widget blocks by name (tabs included; the first of a name wins). */
function pageOwnWidgets(blocks: Block[] | undefined): Map<string, Widget> {
	const widgets = new Map<string, Widget>();
	const visit = (list: Block[]) => {
		for (const block of list) {
			if (block instanceof WidgetBlock) {
				const widget = block.getWidget();
				if (!widgets.has(widget.getName())) widgets.set(widget.getName(), widget);
			}
			visit(block.getChildBlocks());
		}
	};
	visit(blocks ?? []);
	return widgets;
}

import { describe, expect, it, vi } from 'vitest';
import { BaseResource, Page, Panel, t, withLocale } from '../src';
import { createI18n } from '../src/i18n/KratosI18n';
import { registerServerI18n } from '../src/i18n/serverT';
import { Author } from './entities.sql';

const resource = (slug: string, navigationGroup?: string, extra: object = {}): any => {
	class Entry extends BaseResource {
		static slug = slug;
		static entity = Author;
		static label = slug;
		static navigationGroup = navigationGroup;
	}
	return Object.assign(Entry, extra);
};

class ReportPage extends Page {
	static slug = 'report';
	static label = 'Report';
	static navigationGroup = 'Reports';
	static navigationKeywords = ['numbers'];
}

const make = (...resources: any[]) => Panel.make('admin').logger(false).resources(resources).pages([ReportPage]);
const collapsed = async (panel: Panel) => (await panel.getMetadata()).navigation?.collapsedGroups;

describe('navigation groups', () => {
	it('start open unless the panel says otherwise', async () => {
		expect(await panelMeta(make(resource('orders', 'Shop')))).not.toHaveProperty('navigation');
		expect(await collapsed(make(resource('orders', 'Shop')).navigation({ collapsed: true }))).toEqual([
			'Shop',
			'Reports',
		]);
	});

	it('one group wins over all of them', async () => {
		const panel = make(resource('orders', 'Shop'), resource('about', undefined), resource('odd', 'constructor'));
		panel.navigation({ collapsed: true, groups: { Shop: { collapsed: false } } });
		expect(await collapsed(panel)).toEqual(['constructor', 'Reports']);
		panel.navigation({ groups: { Shop: { collapsed: true } } });
		expect(await collapsed(panel)).toEqual(['Shop']);
	});

	it('names no group the user cannot see', async () => {
		const panel = make(
			resource('orders', 'Shop'),
			resource('fraud', 'Investigations'),
			resource('audit', 'Audit', { authorize: () => false }),
			resource('internal', 'Internal', { hidden: true }),
		).navigation({ collapsed: true });
		(panel as any).hooks.metadataFilter = async (meta: any) => ({
			...meta,
			resources: meta.resources.filter((r: any) => r.slug !== 'fraud'),
		});
		expect(await collapsed(panel)).toEqual(['Shop', 'Reports']);
	});

	it('the function form follows the language of the request', async () => {
		const translated = resource('orders');
		Object.defineProperty(translated, 'navigationGroup', { get: () => t('app:shop') });
		const resources = { app: { en: { shop: 'Shop' }, sq: { shop: 'Dyqani' } } };
		registerServerI18n(createI18n({ locales: ['en', 'sq'], defaultLocale: 'en', resources }), 'en');
		const panel = make(translated).navigation(() => ({ groups: { [t('app:shop')]: { collapsed: true } } }));
		expect(await withLocale('sq', () => collapsed(panel))).toEqual(['Dyqani']);
		expect(await withLocale('en', () => collapsed(panel))).toEqual(['Shop']);
	});

	it('start open when the function fails', async () => {
		const panel = make(resource('orders', 'Shop')).navigation(() => {
			throw new Error('no');
		});
		expect(await collapsed(panel)).toBeUndefined();
	});

	it('tells once about a group that does not exist', async () => {
		const warn = vi.fn();
		const panel = make(resource('orders', 'Shop'))
			.logger({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() } as any)
			.navigation({ groups: { Shpo: { collapsed: true } } });
		await panel.getMetadata();
		await panel.getMetadata();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0][0]).toContain('"Shpo"');
	});
});

it('leaves out pages the user may not open', async () => {
	const panel = make(resource('orders', 'Shop')).navigation({ collapsed: true });
	const check = vi.fn(async (_slug: string, user?: any) => user?.id === 1);
	(panel as any).hooks.pageAccessCheck = check;
	const pages = async (id: number) => (await panel.getMetadata({ id } as any)).pages.map(page => page.slug);
	expect(await pages(1)).toEqual(['report']);
	expect(await pages(2)).toEqual([]);
	expect((await panel.getMetadata({ id: 2 } as any)).navigation?.collapsedGroups).toEqual(['Shop']);
	check.mockRejectedValue(new Error('no database'));
	expect(await pages(1)).toEqual([]);
});

it('offers the record search only for resources the user has', async () => {
	const authorize = (user: any) => user?.id === 1;
	const panel = make(resource('orders', 'Shop', { globallySearchableAttributes: ['name'], authorize }));
	expect((await panel.getMetadata({ id: 1 } as any)).globalSearchAvailable).toBe(true);
	expect((await panel.getMetadata({ id: 2 } as any)).globalSearchAvailable).toBe(false);
});

it('sends the words an entry is found by', async () => {
	const meta = await panelMeta(make(resource('orders', 'Shop', { navigationKeywords: ['purchases'] })));
	expect(meta.resources[0].navigationKeywords).toEqual(['purchases']);
	expect(meta.pages[0].navigationKeywords).toEqual(['numbers']);
});

async function panelMeta(panel: Panel): Promise<any> {
	return JSON.parse(JSON.stringify(await panel.getMetadata()));
}

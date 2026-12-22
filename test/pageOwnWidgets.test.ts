import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	BaseResource,
	FormBlock,
	FormBuilder,
	Page,
	StatsWidget,
	TableBuilder,
	TabsBlock,
	TextColumn,
	TextInput,
	WidgetBlock,
} from '../src';
import { consoleLogger, setLogger } from '../src/http/logger';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid (5.1.1): a widget built only in a Page's blocks() got no data. The page answer looked
 * every widget name up in the resources' widgets() and gave `null` plus a warning when none
 * defined it. A page-own widget now runs itself (no entity; page access is its guard). A name
 * a resource also defines keeps the resource widget, its data and its access rules.
 */
const Note = new EntitySchema<any>({
	name: 'Note',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
	} as any,
});

class NoteResource extends BaseResource {
	static slug = 'notes';
	static entity = Note;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
	static widgets() {
		return [StatsWidget.make('notes_total').render(async (em, entity) => em.count(entity, {}))];
	}
}

const entitiesSeen: unknown[] = [];
const pageOwn = (name: string, value: number) =>
	StatsWidget.make(name).render(async (_em, entity) => {
		entitiesSeen.push(entity);
		return value;
	});

class Dashboard extends Page {
	static slug = 'dashboard';
	static label = 'Dashboard';
	static async blocks() {
		return [
			WidgetBlock.make(
				StatsWidget.make('own_notes')
					.render(async em => em.count(Note, {}))
					.color(value => (Number(value) > 0 ? 'text-green-600' : 'text-red-600')),
			),
			WidgetBlock.make(
				StatsWidget.make('own_broken').render(async () => {
					throw new Error('boom');
				}),
			),
			WidgetBlock.make(pageOwn('own_dropped', 7)),
			TabsBlock.make().tab('Inner', [WidgetBlock.make(pageOwn('own_in_tab', 3))]),
			// A resource defines this name: the resource widget wins (1 note, not 99)
			WidgetBlock.make(pageOwn('notes_total', 99)),
		];
	}
}

class Lookup extends Page {
	static slug = 'lookup';
	static label = 'Lookup';
	static async blocks() {
		return [
			FormBlock.make(FormBuilder.make().schema([TextInput.make('q')]))
				.name('find')
				.onSubmit(async () => ({ blocks: [WidgetBlock.make(pageOwn('own_result', 5))] })),
		];
	}
}

const errors: string[] = [];
const warnings: string[] = [];
let app: SqlitePanel;

beforeAll(async () => {
	setLogger({
		...consoleLogger,
		error: (message: string) => void errors.push(message),
		warn: (message: string) => void warnings.push(message),
	});
	app = await startSqlitePanel([Note], [NoteResource], panel => {
		panel.pages([Dashboard, Lookup]);
		panel.registerPageBlocksFilterHook(async blocks =>
			blocks.filter((block: any) => block.widget?.name !== 'own_dropped'),
		);
	});
	const em = app.panel.getEm().fork();
	em.create(Note, { title: 'N' });
	await em.flush();
});

afterAll(async () => {
	await app.close();
	setLogger(consoleLogger);
});

describe('page-own widgets (5.1.1)', () => {
	it('a widget defined only in blocks() runs itself, with its own colour', async () => {
		const body = await (await app.get('/pages/dashboard')).json();
		expect(body.widgetData.own_notes).toBe(1);
		expect(body.page.blocks[0].widget.color).toBe('text-green-600');
		expect(warnings.filter(w => w.includes('not found'))).toEqual([]);
	});

	it('a page-own widget that throws logs and yields null', async () => {
		const body = await (await app.get('/pages/dashboard')).json();
		expect(body.widgetData.own_broken).toBeNull();
		expect(errors.some(e => e.includes('own_broken'))).toBe(true);
	});

	it('pageBlocksFilter still drops a page-own widget, and it does not run', async () => {
		entitiesSeen.length = 0;
		const body = await (await app.get('/pages/dashboard')).json();
		expect(body.page.blocks.map((b: any) => b.widget?.name)).not.toContain('own_dropped');
		expect(body.widgetData.own_dropped).toBeUndefined();
		// own_in_tab ran (no entity); own_dropped did not
		expect(entitiesSeen).toEqual([undefined]);
	});

	it('a page-own widget inside tabs runs', async () => {
		const body = await (await app.get('/pages/dashboard')).json();
		expect(body.widgetData.own_in_tab).toBe(3);
	});

	it('a name a resource also defines keeps the resource widget', async () => {
		const body = await (await app.get('/pages/dashboard')).json();
		expect(body.widgetData.notes_total).toBe(1);
	});

	it('a page-own widget in a form submit answer runs', async () => {
		const res = await app.post('/pages/lookup/blocks/find/submit', { q: 'x' });
		expect(res.status).toBe(200);
		expect((await res.json()).widgetData).toEqual({ own_result: 5 });
	});
});

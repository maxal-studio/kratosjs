import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Page, StatsWidget, TableBuilder, TextColumn, TextInput, WidgetBlock } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Wave 6 (pre-existing): a page's widget block ran the resource widget of that name with no
 * check on the resource: a user who may not read the resource (capabilities) or whose table
 * hides the widget (`tableSchemaFilter`, the permissions plugin) still got its data on a page.
 * The page answer now leaves such a widget block out, as the resource widgets answer does.
 */
const Secret = new EntitySchema<any>({
	name: 'Secret',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
	} as any,
});
const Note = new EntitySchema<any>({
	name: 'Note',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
	} as any,
});

const total = (name: string) => StatsWidget.make(name).render(async (em, entity) => em.count(entity, {}));

class SecretResource extends BaseResource {
	static slug = 'secrets';
	static entity = Secret;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
	static widgets() {
		return [total('secrets_total')];
	}
}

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
		return [total('notes_total'), total('notes_hidden')];
	}
}

class Dashboard extends Page {
	static slug = 'dashboard';
	static label = 'Dashboard';
	static async blocks() {
		return [
			WidgetBlock.make(total('secrets_total')),
			WidgetBlock.make(total('notes_total')),
			WidgetBlock.make(total('notes_hidden')),
		];
	}
}

let app: SqlitePanel;

beforeAll(async () => {
	app = await startSqlitePanel([Secret, Note], [SecretResource, NoteResource], panel => {
		panel.pages([Dashboard]);
		// Nobody may read secrets; the notes table hides one widget
		panel.registerCapabilitiesFilterHook(async (caps, slug) =>
			slug === 'secrets' ? { ...caps, canView: false } : caps,
		);
		panel.registerTableSchemaFilterHook(async (schema, slug) =>
			slug === 'notes' && Array.isArray(schema.widgets)
				? { ...schema, widgets: schema.widgets.filter((w: any) => w.name !== 'notes_hidden') }
				: schema,
		);
	});
	const em = app.panel.getEm().fork();
	em.create(Secret, { title: 'S' });
	em.create(Note, { title: 'N' });
	await em.flush();
});

afterAll(async () => {
	await app.close();
});

describe('page widgets respect the resource they come from (wave 6)', () => {
	it('a widget of a resource the user cannot read is left out of the page', async () => {
		const body = await (await app.get('/pages/dashboard')).json();
		const names = body.page.blocks.map((b: any) => b.widget?.name);
		expect(names).not.toContain('secrets_total');
		expect(body.widgetData?.secrets_total).toBeUndefined();
	});

	it("a widget the resource's table hides from the user is left out of the page", async () => {
		const body = await (await app.get('/pages/dashboard')).json();
		const names = body.page.blocks.map((b: any) => b.widget?.name);
		expect(names).toEqual(['notes_total']);
		expect(body.widgetData).toEqual({ notes_total: 1 });
	});
});

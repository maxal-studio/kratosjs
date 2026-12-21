import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Page, StatsWidget, TableBuilder, TextColumn, TextInput, WidgetBlock } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #10: `StatsWidget.color()` took a fixed string. It now also takes
 * `(value, ctx) => string`, resolved on the server with the widget's data, in the
 * resource widgets answer and in page answers.
 */
const Hold = new EntitySchema<any>({
	name: 'Hold',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
	} as any,
});

const seen: any[] = [];

const pending = () =>
	StatsWidget.make('holds_pending')
		.label('Pending holds')
		.color((value: number | null, ctx) => {
			seen.push({ value, ctx });
			return (value ?? 0) > 0 ? 'text-red-600' : 'text-green-600';
		})
		.render(async (em, entity) => em.count(entity, {}));

class HoldResource extends BaseResource {
	static slug = 'holds';
	static entity = Hold;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
	static widgets() {
		return [
			pending(),
			StatsWidget.make('holds_static')
				.color('text-blue-600')
				.render(async () => 1),
		];
	}
}

class Dashboard extends Page {
	static slug = 'dashboard';
	static label = 'Dashboard';
	static async blocks() {
		return [WidgetBlock.make(pending()), WidgetBlock.make(StatsWidget.make('holds_static').color('text-blue-600'))];
	}
}

let app: SqlitePanel;

beforeAll(async () => {
	app = await startSqlitePanel([Hold], [HoldResource], panel => panel.pages([Dashboard]));
	const em = app.panel.getEm().fork();
	em.create(Hold, { title: 'One' });
	await em.flush();
});

afterAll(async () => {
	await app.close();
});

describe('widget colour from the value (Gamnoid #10)', () => {
	it('the resource widgets answer carries the colour computed from the data', async () => {
		seen.length = 0;
		const res = await app.post('/holds/widgets', {});
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.widgets.holds_pending).toBe(1);
		expect(body.colors).toEqual({ holds_pending: 'text-red-600', holds_static: 'text-blue-600' });
		expect(seen[0].value).toBe(1);
		expect(seen[0].ctx).toHaveProperty('name', 'holds_pending');
	});

	it('a colour function is not serialized into the schema as source code', async () => {
		const body = await (await app.get('/holds/schema/table')).json();
		const widget = body.schema.widgets.find((w: any) => w.name === 'holds_pending');
		expect(widget.color).toBeUndefined();
	});

	it('a page answer carries the resolved colour on the widget block', async () => {
		const res = await app.get('/pages/dashboard');
		expect(res.status).toBe(200);
		const body = await res.json();
		const colors = body.page.blocks.map((b: any) => b.widget.color);
		expect(colors).toEqual(['text-red-600', 'text-blue-600']);
		expect(body.widgetData.holds_pending).toBe(1);
	});
});

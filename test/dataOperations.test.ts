import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Action, BaseResource, FormBuilder, TableBuilder, TextColumn, TextInput, type DataOperation } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #31 and #12: the records of a row action went through `dataFilter('update')`, so a
 * role allowed to run an action but not to edit got "no valid records"; an export went
 * through `dataFilter('list')`, so it could not be limited apart from the list. Actions and
 * exports now have their own operations, `'action'` (with the action's name) and `'export'`.
 */
const Order = new EntitySchema<any>({
	name: 'Order',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
	} as any,
});

const calls: { operation: DataOperation; action?: string; format?: string }[] = [];
const state = { refuse: new Set<DataOperation>(), ran: false, exported: -1 };

class OrderResource extends BaseResource {
	static slug = 'orders';
	static entity = Order;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title')])
			.actions([Action.make('refund')]);
	}
	static actions() {
		return {
			refund: async () => {
				state.ran = true;
				return { success: true };
			},
		};
	}
}

let app: SqlitePanel;
let id: number;

beforeAll(async () => {
	app = await startSqlitePanel([Order], [OrderResource], panel => {
		panel.registerDataFilterHook((records, _slug, operation, _user, details) => {
			calls.push({ operation, ...details });
			return state.refuse.has(operation) ? [] : records;
		});
		panel.registerExporter('csv', rows => {
			state.exported = rows.length;
			return { content: 'x', contentType: 'text/csv', filename: 'o.csv' };
		});
	});
	const em = app.panel.getEm().fork();
	const order = em.create(Order, { title: 'One' });
	await em.flush();
	id = order.id;
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	calls.length = 0;
	state.refuse.clear();
	state.ran = false;
	state.exported = -1;
});

describe('actions and exports are dataFilter operations of their own', () => {
	it("an action's records are checked as 'action' with the action's name", async () => {
		state.refuse.add('update');
		const res = await app.post('/orders/actions', { action: 'refund', data: { recordIds: [id] } });
		expect(res.status).toBe(200);
		expect(state.ran).toBe(true);
		expect(calls).toEqual([{ operation: 'action', action: 'refund' }]);
	});

	it("refusing 'action' refuses the action", async () => {
		state.refuse.add('action');
		const res = await app.post('/orders/actions', { action: 'refund', data: { recordIds: [id] } });
		expect(res.status).toBe(403);
		expect(state.ran).toBe(false);
	});

	it("an export of the list is checked as 'export'", async () => {
		state.refuse.add('list');
		const res = await app.post('/orders/export', { format: 'csv' });
		expect(res.status).toBe(200);
		expect(state.exported).toBe(1);
		expect(calls.map(c => c.operation)).toEqual(['export']);
		expect(calls[0].format).toBe('csv');
	});

	it("an export of selected rows is checked as 'export'; a refused row refuses the export", async () => {
		state.refuse.add('export');
		const res = await app.post('/orders/export', { format: 'csv', recordIds: [id] });
		// The user asked for these rows: one the hook removes is a 403, not a silently shorter file
		expect(res.status).toBe(403);
		expect(state.exported).toBe(-1);
		expect(calls.map(c => c.operation)).toEqual(['export']);
	});
});

import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	BaseResource,
	BulkAction,
	ForbiddenError,
	FormBuilder,
	TableBuilder,
	TextColumn,
	TextInput,
	TooManyRequestsError,
	type ResourceHooks,
} from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #44: with find hooks, `findManyById` (row and bulk actions, bulk delete, export of
 * selected rows) used to swallow every error from `findById`: a hook's deliberate refusal
 * (429, 403) or a broken database became "record missing" (404 or a shorter export).
 */
const Entry = new EntitySchema<any>({
	name: 'Entry',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
	} as any,
});

const state = { refuse: undefined as Error | undefined, ran: false, exported: -1 };

class EntryResource extends BaseResource {
	static slug = 'entries';
	static entity = Entry;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title')])
			.bulkActions([BulkAction.make('mark')]);
	}
	static actions() {
		return {
			mark: async () => {
				state.ran = true;
				return { success: true };
			},
		};
	}
	static hooks(): ResourceHooks {
		return {
			beforeFindById: [
				() => {
					if (state.refuse) throw state.refuse;
				},
			],
		};
	}
}

let app: SqlitePanel;
let id: number;

beforeAll(async () => {
	app = await startSqlitePanel([Entry], [EntryResource], panel => {
		panel.registerExporter('csv', rows => {
			state.exported = rows.length;
			return { content: 'x', contentType: 'text/csv', filename: 'e.csv' };
		});
	});
	const em = app.panel.getEm().fork();
	const entry = em.create(Entry, { title: 'One' });
	await em.flush();
	id = entry.id;
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	state.refuse = undefined;
	state.ran = false;
	state.exported = -1;
});

describe('a refusal in a find hook reaches the client', () => {
	it('a 429 from the hook answers the bulk action with 429', async () => {
		state.refuse = new TooManyRequestsError('Slow down');
		const res = await app.post('/entries/actions', { action: 'mark', data: { recordIds: [id] } });
		expect(res.status).toBe(429);
		expect(state.ran).toBe(false);
	});

	it('a 403 from the hook answers bulk delete with 403', async () => {
		state.refuse = new ForbiddenError('Not yours');
		const res = await app.post('/entries/bulk-delete', { ids: [id] });
		expect(res.status).toBe(403);
		expect(await app.panel.getEm().fork().findOne(Entry, { id })).not.toBeNull();
	});

	it('a refusal stops the export of selected rows instead of exporting the rest', async () => {
		state.refuse = new TooManyRequestsError('Slow down');
		const res = await app.post('/entries/export', { format: 'csv', recordIds: [id] });
		expect(res.status).toBe(429);
		expect(state.exported).toBe(-1);
	});

	it('a database error is a 500, not a missing record', async () => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const adapter = app.panel.getResource('entries')!.adapter;
		const find = vi.spyOn(adapter, 'findById').mockRejectedValueOnce(new Error('connection lost'));
		const res = await app.post('/entries/actions', { action: 'mark', data: { recordIds: [id] } });
		find.mockRestore();
		spy.mockRestore();
		expect(res.status).toBe(500);
	});

	it('a missing id is still "not found"', async () => {
		const res = await app.post('/entries/actions', { action: 'mark', data: { recordIds: [999999] } });
		expect(res.status).toBe(404);
	});
});

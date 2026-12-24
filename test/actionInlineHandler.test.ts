import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Action, BaseResource, BulkAction, FormBuilder, TableBuilder, TextColumn, TextInput } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * `Action.action(handler)` (W7 core item 3, found by E2): an action's own handler went into a
 * global `ActionRegistry` that core never read, so only handlers of the resource's static
 * `actions()` ran and an inline one answered 404 `handler_not_found`. Core now runs the inline
 * handler of the table's action of that name when `static actions()` has none; a static handler
 * of the same name wins.
 */
const Note = new EntitySchema<any>({
	name: 'InlineNote',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
	} as any,
});

const ran: Array<{ name: string; records: unknown[]; formData?: unknown }> = [];

class NoteResource extends BaseResource {
	static slug = 'inline-notes';
	static entity = Note;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title')])
			.actions([
				Action.make('pin').action(async data => {
					ran.push({ name: 'pin', records: data.records!.map(r => r.id) });
					return { success: true, message: 'Pinned inline' };
				}),
				// Both: the static handler wins
				Action.make('archive').action(async () => {
					ran.push({ name: 'archive-inline', records: [] });
					return { success: true };
				}),
				Action.make('nothing'),
				// The same checks as a static handler: hidden, disabled per record, refused by a hook
				Action.make('secret')
					.hidden()
					.action(async () => {
						ran.push({ name: 'secret', records: [] });
					}),
				Action.make('onlyOne')
					.disabled(({ record }) => record?.title !== 'one')
					.action(async () => {
						ran.push({ name: 'onlyOne', records: [] });
					}),
				Action.make('gated').action(async () => {
					ran.push({ name: 'gated', records: [] });
				}),
			])
			.bulkActions([
				BulkAction.make('tagMany')
					.form(FormBuilder.make().schema([TextInput.make('tag').required()]))
					.action(async data => {
						ran.push({ name: 'tagMany', records: data.records!.map(r => r.id), formData: data.formData });
						return { success: true, data: { count: data.records!.length } };
					}),
			])
			.headerActions([
				Action.make('refresh').action(async data => {
					ran.push({ name: 'refresh', records: data.records ?? [] });
					// Returning nothing is a success
				}),
				Action.make('fail').action(async () => ({ success: false, message: 'Inline refused' })),
			]);
	}
	static actions() {
		return {
			archive: async () => {
				ran.push({ name: 'archive-static', records: [] });
				return { success: true };
			},
		};
	}
}

let ctx: SqlitePanel;
let first: number;
let second: number;

beforeAll(async () => {
	ctx = await startSqlitePanel([Note], [NoteResource], panel => {
		panel.registerActionAccessCheckHook(async action => action !== 'gated');
	});
	first = ((await (await ctx.post('/inline-notes', { title: 'one' })).json()) as any).data.id;
	second = ((await (await ctx.post('/inline-notes', { title: 'two' })).json()) as any).data.id;
	expect(first).toBeGreaterThan(0);
});

afterAll(async () => {
	await ctx.close();
});

beforeEach(() => {
	ran.length = 0;
});

const run = (action: string, data: Record<string, unknown>) => ctx.post('/inline-notes/actions', { action, data });

describe('Action.action(handler): inline handlers run', () => {
	it('the schemas say an action with an inline handler has one, so the admin sends it', async () => {
		// The admin's buttons do nothing for an action whose `hasHandler` is false
		const flags = (actions: any[]) => Object.fromEntries(actions.map(a => [a.name, a.hasHandler]));
		const table = ((await (await ctx.get('/inline-notes/schema/table')).json()) as any).schema;
		expect(flags(table.actions)).toMatchObject({ pin: true, archive: true, nothing: false });
		expect(flags(table.bulkActions)).toMatchObject({ tagMany: true });
		expect(flags(table.headerActions)).toMatchObject({ refresh: true, fail: true });
		const form = ((await (await ctx.get('/inline-notes/schema/form')).json()) as any).schema;
		expect(flags(form.actions)).toMatchObject({ pin: true, nothing: false });
	});

	it('runs a row action’s inline handler with the loaded records', async () => {
		const res = await run('pin', { recordIds: [first] });
		expect(res.status).toBe(200);
		expect(((await res.json()) as any).message).toBe('Pinned inline');
		expect(ran).toEqual([{ name: 'pin', records: [first] }]);
	});

	it('runs a bulk action’s inline handler with the validated form data', async () => {
		const res = await run('tagMany', { recordIds: [first, second], formData: { tag: 'red', extra: 'dropped' } });
		expect(res.status).toBe(200);
		expect(((await res.json()) as any).data).toEqual({ count: 2 });
		expect(ran).toEqual([{ name: 'tagMany', records: [first, second], formData: { tag: 'red' } }]);
		// The form still validates: a required field missing is a 400, and the handler never runs
		ran.length = 0;
		expect((await run('tagMany', { recordIds: [first], formData: {} })).status).toBe(400);
		expect(ran).toEqual([]);
	});

	it('runs a header action’s inline handler without records; nothing returned is a success', async () => {
		const res = await run('refresh', {});
		expect(res.status).toBe(200);
		expect(ran).toEqual([{ name: 'refresh', records: [] }]);
	});

	it('answers 400 with the message of an inline handler that returns success: false', async () => {
		const res = await run('fail', {});
		expect(res.status).toBe(400);
		expect(((await res.json()) as any).message).toBe('Inline refused');
	});

	it('prefers the static actions() handler of the same name', async () => {
		expect((await run('archive', { recordIds: [first] })).status).toBe(200);
		expect(ran.map(r => r.name)).toEqual(['archive-static']);
	});

	it('still answers 404 for an action without any handler', async () => {
		expect((await run('nothing', { recordIds: [first] })).status).toBe(404);
	});

	it('an inline handler gets the checks a static one gets: hidden, disabled, the access hook, records', async () => {
		expect((await run('secret', { recordIds: [first] })).status).toBe(403);
		expect((await run('onlyOne', { recordIds: [second] })).status).toBe(403);
		expect((await run('onlyOne', { recordIds: [first, second] })).status).toBe(403);
		expect((await run('gated', { recordIds: [first] })).status).toBe(403);
		// A row action without records is refused before its handler
		const none = await run('pin', {});
		expect(none.status).toBe(400);
		expect(((await none.json()) as any).code).toBe('records_required');
		expect(ran).toEqual([]);
		expect((await run('onlyOne', { recordIds: [first] })).status).toBe(200);
		expect(ran.map(r => r.name)).toEqual(['onlyOne']);
	});
});

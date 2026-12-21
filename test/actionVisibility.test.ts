import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Action, BaseResource, BulkAction, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * Gamnoid #7: an action could not be hidden or disabled per record and per user (hide
 * Approve from the admin who requested the hold). `Action.visible(({ record, user }) => …)`
 * and `.disabled(…)` are evaluated on the server for every row of a list answer and for
 * the record of a findById answer, and enforced when the action runs (403).
 *
 * Also: an action declaring `.writes()` needs `canEdit` (the default stays `canView`).
 */
const Hold = new EntitySchema<any>({
	name: 'Hold',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		requestedBy: { type: 'string' },
		status: { type: 'string' },
	} as any,
});

const ran: string[] = [];

class HoldResource extends BaseResource {
	static slug = 'holds';
	static entity = Hold;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title'), TextColumn.make('requestedBy'), TextColumn.make('status')])
			.actions([
				// Not shown to the admin who asked for the hold
				Action.make('approve').visible(({ record, user }) => record?.requestedBy !== user?.id),
				// Shown, but greyed out once the hold is closed
				Action.make('reopen').disabled(({ record }) => record?.status !== 'closed'),
				Action.make('note'),
			])
			.bulkActions([
				BulkAction.make('approveMany').visible(({ record, user }) => record?.requestedBy !== user?.id),
			])
			.headerActions([Action.make('audit').visible(({ user }) => user?.id === 'boss')]);
	}
	static actions() {
		const run = (name: string) => async () => {
			ran.push(name);
			return { success: true };
		};
		return {
			approve: run('approve'),
			reopen: run('reopen'),
			note: run('note'),
			approveMany: run('approveMany'),
			audit: run('audit'),
		};
	}
}

const Ledger = new EntitySchema<any>({
	name: 'Ledger',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
	} as any,
});

class LedgerResource extends BaseResource {
	static slug = 'ledgers';
	static entity = Ledger;
	static canEdit = false;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title')])
			.actions([Action.make('recalculate').writes(), Action.make('preview')]);
	}
	static actions() {
		return {
			recalculate: async () => {
				ran.push('recalculate');
				return { success: true };
			},
			preview: async () => {
				ran.push('preview');
				return { success: true };
			},
		};
	}
}

let adapter: InMemoryHttpAdapter;
let api: string;
let mine: number;
let other: number;
let closed: number;
let ledger: number;

const send = (path: string, user: string, body?: unknown, method = 'POST') =>
	fetch(`${api}${path}`, {
		method,
		headers: { 'Content-Type': 'application/json', 'x-test-user': user },
		body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
	});

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	const panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Hold, Ledger], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([HoldResource, LedgerResource] as any);
	// The signed-in user comes from a test header (no auth manager in this panel)
	panel.use(async (req, _reply, next) => {
		const id = req.headers['x-test-user'];
		if (typeof id === 'string') (req as any).authUser = { id };
		await next();
	});
	await panel.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;

	const em = panel.getEm().fork();
	const a = em.create(Hold, { title: 'Mine', requestedBy: 'ann', status: 'open' });
	const b = em.create(Hold, { title: 'Other', requestedBy: 'bob', status: 'open' });
	const c = em.create(Hold, { title: 'Closed', requestedBy: 'bob', status: 'closed' });
	const l = em.create(Ledger, { title: 'L' });
	await em.flush();
	mine = a.id;
	other = b.id;
	closed = c.id;
	ledger = l.id;
});

afterAll(async () => {
	await adapter.close();
});

beforeEach(() => {
	ran.length = 0;
});

describe('per-record action visibility (Gamnoid #7)', () => {
	it('a list answer carries the state of the conditional actions for each row', async () => {
		const res = await send('/holds/list', 'ann', {});
		expect(res.status).toBe(200);
		const body = await res.json();
		const byTitle = Object.fromEntries(body.data.map((row: any) => [row.title, row.__actions]));
		expect(byTitle.Mine.approve).toEqual({ visible: false, disabled: false });
		expect(byTitle.Other.approve).toEqual({ visible: true, disabled: false });
		expect(byTitle.Other.reopen).toEqual({ visible: true, disabled: true });
		expect(byTitle.Closed.reopen).toEqual({ visible: true, disabled: false });
		expect(byTitle.Mine.approveMany).toEqual({ visible: false, disabled: false });
		// Actions without a condition are not listed
		expect(byTitle.Mine.note).toBeUndefined();
	});

	it('a findById answer asked with ?actions=1 carries the state of the record', async () => {
		const res = await send(`/holds/${mine}?actions=1`, 'ann', undefined, 'GET');
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.metadata.actions.approve).toEqual({ visible: false, disabled: false });
		expect(body.data.__actions).toBeUndefined();
		// Without it the table is not built for a record answer
		const plain = await (await send(`/holds/${mine}`, 'ann', undefined, 'GET')).json();
		expect(plain.metadata.actions).toBeUndefined();
	});

	it('running a hidden action on the record is refused with 403', async () => {
		const res = await send('/holds/actions', 'ann', { action: 'approve', data: { recordIds: [mine] } });
		expect(res.status).toBe(403);
		expect(ran).toEqual([]);
	});

	it('running a disabled action is refused with 403', async () => {
		const res = await send('/holds/actions', 'ann', { action: 'reopen', data: { recordIds: [other] } });
		expect(res.status).toBe(403);
		expect(ran).toEqual([]);
	});

	it('the same actions run on the records they are offered for', async () => {
		expect((await send('/holds/actions', 'ann', { action: 'approve', data: { recordIds: [other] } })).status).toBe(
			200,
		);
		expect((await send('/holds/actions', 'ann', { action: 'reopen', data: { recordIds: [closed] } })).status).toBe(
			200,
		);
		expect(ran).toEqual(['approve', 'reopen']);
	});

	it('a bulk action is refused when one selected record hides it', async () => {
		const res = await send('/holds/actions', 'ann', {
			action: 'approveMany',
			data: { recordIds: [other, mine] },
			isBulk: true,
		});
		expect(res.status).toBe(403);
		expect(ran).toEqual([]);
	});

	it('a header action is evaluated without a record: hidden from the schema and refused', async () => {
		const ann = await (await send('/holds/schema/table', 'ann', undefined, 'GET')).json();
		expect((ann.schema.headerActions ?? []).map((a: any) => a.name)).not.toContain('audit');
		const boss = await (await send('/holds/schema/table', 'boss', undefined, 'GET')).json();
		expect(boss.schema.headerActions.map((a: any) => a.name)).toContain('audit');

		expect((await send('/holds/actions', 'ann', { action: 'audit', data: {} })).status).toBe(403);
		expect((await send('/holds/actions', 'boss', { action: 'audit', data: {} })).status).toBe(200);
		expect(ran).toEqual(['audit']);
	});
});

describe('.writes() actions need canEdit', () => {
	it('an action that writes is refused on a resource the user cannot edit', async () => {
		const res = await send('/ledgers/actions', 'ann', { action: 'recalculate', data: { recordIds: [ledger] } });
		expect(res.status).toBe(403);
		expect(ran).toEqual([]);
	});

	it('an action that does not declare writes still only needs canView', async () => {
		const res = await send('/ledgers/actions', 'ann', { action: 'preview', data: { recordIds: [ledger] } });
		expect(res.status).toBe(200);
		expect(ran).toEqual(['preview']);
	});

	it('the table schema leaves out writing actions when the user cannot edit', async () => {
		const body = await (await send('/ledgers/schema/table', 'ann', undefined, 'GET')).json();
		const names = body.schema.actions.map((a: any) => a.name);
		expect(names).toEqual(['preview']);
	});
});

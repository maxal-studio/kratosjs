import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	BaseResource,
	BulkAction,
	FormBuilder,
	StatsWidget,
	TableBuilder,
	TextColumn,
	TextInput,
	TooManyRequestsError,
	type ReadEvent,
	type ResourceHooks,
} from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #42: an `onRead` hook runs once per request after the rows are read and before
 * they are sent (list, view, search, export, relation list), with the rows that leave; never
 * for the widgets request or for the records an action loads. Metering and auditing of views
 * hang there; a refusal (a 429) stops the answer.
 */
const Group = new EntitySchema<any>({
	name: 'Group',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
	} as any,
});

const Backup = new EntitySchema<any>({
	name: 'Backup',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		label: { type: 'string' },
		groupId: { type: 'number', nullable: true },
		hidden: { type: 'boolean', default: false },
	} as any,
});

const reads: { operation: string; labels: string[]; resource: string }[] = [];
const state = { refuse: false };

class BackupResource extends BaseResource {
	static slug = 'backups';
	static entity = Backup;
	static globallySearchableAttributes = ['label'];
	static form() {
		return FormBuilder.make().schema([TextInput.make('label')]);
	}
	static table() {
		return (
			TableBuilder.make()
				.columns([TextColumn.make('label').searchable()])
				// A list loads only what the table uses: the dataFilter below reads `hidden`
				.extraFields(['hidden'])
				.bulkActions([BulkAction.make('touch')])
		);
	}
	static actions() {
		return { touch: async () => ({ success: true }) };
	}
	static widgets() {
		return [StatsWidget.make('count').render(async () => 1)];
	}
	static hooks(): ResourceHooks {
		return {
			onRead: [
				(event: ReadEvent) => {
					reads.push({
						operation: event.operation,
						labels: event.records.map(r => r.label).sort(),
						resource: event.resourceClass.getSlug(),
					});
					if (state.refuse) throw new TooManyRequestsError('Lookup limit reached');
				},
			],
		};
	}
}

class GroupResource extends BaseResource {
	static slug = 'groups';
	static entity = Group;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static relations() {
		return [{ name: 'backups', resource: BackupResource, localKey: 'id', foreignKey: 'groupId' }] as any;
	}
}

let app: SqlitePanel;
const ids: Record<string, number> = {};

beforeAll(async () => {
	app = await startSqlitePanel([Group, Backup], [BackupResource, GroupResource], panel => {
		panel.registerExporter('csv', () => ({ content: 'x', contentType: 'text/csv', filename: 'b.csv' }));
		panel.registerDataFilterHook(records => records.filter(r => !r.hidden));
	});
	const em = app.panel.getEm().fork();
	const group = em.create(Group, { name: 'G' });
	await em.flush();
	ids.group = group.id;
	for (const [label, hidden] of [
		['one', false],
		['two', false],
		['secret', true],
	] as const) {
		const b = em.create(Backup, { label, hidden, groupId: group.id });
		await em.flush();
		ids[label] = b.id;
	}
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	reads.length = 0;
	state.refuse = false;
});

describe('onRead', () => {
	it('runs once for a list, with the rows that are sent', async () => {
		expect((await app.post('/backups/list')).status).toBe(200);
		expect(reads).toEqual([{ operation: 'list', labels: ['one', 'two'], resource: 'backups' }]);
	});

	it('runs for the record view', async () => {
		expect((await app.get(`/backups/${ids.one}`)).status).toBe(200);
		expect(reads).toEqual([{ operation: 'view', labels: ['one'], resource: 'backups' }]);
	});

	it('runs for global search', async () => {
		expect((await app.post('/global-search', { query: 'one' })).status).toBe(200);
		expect(reads).toEqual([{ operation: 'search', labels: ['one'], resource: 'backups' }]);
	});

	it('runs for an export', async () => {
		expect((await app.post('/backups/export', { format: 'csv' })).status).toBe(200);
		expect(reads).toEqual([{ operation: 'export', labels: ['one', 'two'], resource: 'backups' }]);
	});

	it('runs for a relation list, on the related resource', async () => {
		expect((await app.post(`/groups/${ids.group}/relations/backups/list`)).status).toBe(200);
		expect(reads).toEqual([{ operation: 'relation', labels: ['one', 'two'], resource: 'backups' }]);
	});

	it('does not run for the widgets request or for the records an action loads', async () => {
		expect((await app.post('/backups/widgets')).status).toBe(200);
		const res = await app.post('/backups/actions', { action: 'touch', data: { recordIds: [ids.one] } });
		expect(res.status).toBe(200);
		expect(reads).toEqual([]);
	});

	it('a refusal stops the answer', async () => {
		state.refuse = true;
		const res = await app.post('/backups/list');
		expect(res.status).toBe(429);
		expect(JSON.stringify(await res.json())).not.toContain('"one"');
	});

	it('a refusal in global search answers the search with it (not a silent gap)', async () => {
		state.refuse = true;
		const res = await app.post('/global-search', { query: 'one' });
		expect(res.status).toBe(429);
		expect(JSON.stringify(await res.json())).not.toContain('"one"');
	});

	it('a refusal of the record view and of an export keeps its status', async () => {
		state.refuse = true;
		expect((await app.get(`/backups/${ids.one}`)).status).toBe(429);
		expect((await app.post('/backups/export', { format: 'csv' })).status).toBe(429);
	});
});

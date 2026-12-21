import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, TableBuilder, TextColumn, TextInput, type ResourceHooks } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #45: `POST /:parent/:id/relations/:name/list` lists the related resource. Its
 * `beforeList`/`afterList` hooks (where an app scopes and meters rows) used to be skipped:
 * only `beforeListRelated`/`afterListRelated` ran, so a relation opened every row.
 */
const Owner = new EntitySchema<any>({
	name: 'Owner',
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
		ownerId: { type: 'number' },
		visible: { type: 'boolean' },
	} as any,
});

const state = { operations: [] as string[], afterListRows: -1, replaceParams: false };

class BackupResource extends BaseResource {
	static slug = 'backups';
	static entity = Backup;
	static form() {
		return FormBuilder.make().schema([TextInput.make('label')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('label')]);
	}
	static hooks(): ResourceHooks {
		return {
			beforeList: [
				ctx => {
					state.operations.push(ctx.operation);
					if (state.replaceParams) {
						// A hook that replaces the query must not lose the relation's parent
						ctx.input.params = { filters: { visible: true } };
					} else {
						ctx.input.params!.filters = { ...ctx.input.params!.filters, visible: true };
					}
				},
			],
			afterList: [
				ctx => {
					state.afterListRows = ctx.output.records.length;
				},
			],
		};
	}
}

class OwnerResource extends BaseResource {
	static slug = 'owners';
	static entity = Owner;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static relations() {
		return [{ name: 'backups', resource: BackupResource, localKey: 'id', foreignKey: 'ownerId' }] as any;
	}
}

let app: SqlitePanel;
let ann: number;

beforeAll(async () => {
	app = await startSqlitePanel([Owner, Backup], [BackupResource, OwnerResource]);
	const em = app.panel.getEm().fork();
	const a = em.create(Owner, { name: 'Ann' });
	const b = em.create(Owner, { name: 'Bob' });
	await em.flush();
	ann = a.id;
	em.create(Backup, { label: 'ann shown', ownerId: a.id, visible: true });
	em.create(Backup, { label: 'ann hidden', ownerId: a.id, visible: false });
	em.create(Backup, { label: 'bob shown', ownerId: b.id, visible: true });
	await em.flush();
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	state.operations = [];
	state.afterListRows = -1;
	state.replaceParams = false;
});

describe('relation lists run the related resource list hooks', () => {
	it("beforeList's scope applies to the relation list", async () => {
		const res = await app.post(`/owners/${ann}/relations/backups/list`);
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.map((r: any) => r.label)).toEqual(['ann shown']);
		expect(state.operations).toEqual(['listRelated']);
		expect(state.afterListRows).toBe(1);
	});

	it("a hook that replaces the query keeps the relation's parent", async () => {
		state.replaceParams = true;
		const body = await (await app.post(`/owners/${ann}/relations/backups/list`)).json();
		expect(body.data.map((r: any) => r.label)).toEqual(['ann shown']);
	});
});

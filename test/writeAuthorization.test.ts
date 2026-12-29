import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	Action,
	BaseResource,
	BulkAction,
	FormBuilder,
	HiddenInput,
	Panel,
	SelectInput,
	TableBuilder,
	TextColumn,
	TextInput,
	type HookContext,
	type ResourceHooks,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * Writes used to accept any field of the form, whatever the form let the user do:
 * disabled, read-only and hidden fields (also those a formSchemaFilter hides or
 * locks) could be set, update and delete skipped the find hooks and dataFilter,
 * actions ran undeclared or with unchecked form data, and a hidden input or text
 * field could carry an object the ORM turned into a related row.
 */
const Ticket = new EntitySchema<any>({
	name: 'Ticket',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		status: { type: 'string', nullable: true },
		salary: { type: 'number', nullable: true },
		secret: { type: 'string', nullable: true },
		code: { type: 'string', nullable: true },
		tenant: { type: 'string', nullable: true },
		priority: { type: 'string', nullable: true },
		ref: { type: 'string', nullable: true },
		parentId: { type: 'number', nullable: true },
		amount: { type: 'string', nullable: true },
		budget: { type: 'string', nullable: true },
	} as any,
});

const Project = new EntitySchema<any>({
	name: 'Project',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
	} as any,
});

const state = {
	tenant: 'a',
	/** Titles the dataFilter hook refuses for update/delete. */
	lockedTitles: new Set<string>(),
	/** Field names the formSchemaFilter hook marks read-only / removes. */
	readOnlyFields: new Set<string>(),
	removedFields: new Set<string>(),
	lastChanges: undefined as HookContext['output']['changes'],
	lastAction: undefined as any,
};

class TicketResource extends BaseResource {
	static slug = 'tickets';
	static entity = Ticket;
	static recordTitleAttribute = 'title';
	static form() {
		return FormBuilder.make().schema([
			TextInput.make('title'),
			TextInput.make('status').disabled(),
			TextInput.make('salary').readOnly(),
			TextInput.make('secret').hidden(),
			TextInput.make('code').disabled((ctx: any) => ctx.operation === 'edit'),
			TextInput.make('tenant').hidden().dehydrated(),
			SelectInput.make('priority').options({ low: 'Low', high: 'High' }),
			HiddenInput.make('ref'),
			// Locked once the (read-only) status is approved
			TextInput.make('amount').disabled((ctx: any) => ctx.get('status') === 'approved'),
			// Only for a ticket of a project (the relation's foreign key)
			TextInput.make('budget').disabled((ctx: any) => !ctx.get('parentId')),
		]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title')])
			.actions([
				Action.make('close').form(
					FormBuilder.make().schema([TextInput.make('reason').required().rules(['max:5'])]),
				),
			])
			.bulkActions([BulkAction.make('archive')]);
	}
	static actions() {
		const record = async (data: any) => {
			state.lastAction = data;
			return { success: true };
		};
		return { close: record, archive: record, secretAction: record };
	}
	static hooks(): ResourceHooks {
		return {
			// An app scopes records to the current tenant in its find hook
			afterFindById: [
				(ctx: HookContext) => {
					const record = ctx.output.records[0];
					if (record && record.tenant && record.tenant !== state.tenant) ctx.output.records = [null];
				},
			],
			afterUpdate: [
				(ctx: HookContext) => {
					state.lastChanges = ctx.output.changes;
				},
			],
		};
	}
}

class ProjectResource extends BaseResource {
	static slug = 'projects';
	static entity = Project;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static relations() {
		return [
			{
				name: 'tickets',
				resource: TicketResource,
				label: 'Ticket',
				pluralLabel: 'Tickets',
				localKey: 'id',
				foreignKey: 'parentId', // not a field of the ticket form
				relatedKey: 'id',
			},
		] as any;
	}
}

let panel: Panel;
let adapter: InMemoryHttpAdapter;
let api: string;

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Ticket, Project], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([TicketResource, ProjectResource]);
	panel.registerDataFilterHook((records, _slug, operation) =>
		// 5.0 (Gamnoid #31): action records are their own operation, 'action'
		operation === 'update' || operation === 'delete' || operation === 'action'
			? records.filter(r => !state.lockedTitles.has(r?.title))
			: records,
	);
	panel.registerFormSchemaFilterHook(schema => ({
		...schema,
		components: schema.components
			.filter((c: any) => !state.removedFields.has(c.name))
			.map((c: any) => (state.readOnlyFields.has(c.name) ? { ...c, readOnly: true } : c)),
	}));
	await panel.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
});

afterAll(async () => {
	await adapter.close();
});

beforeEach(() => {
	state.tenant = 'a';
	state.lockedTitles.clear();
	state.readOnlyFields.clear();
	state.removedFields.clear();
	state.lastChanges = undefined;
	state.lastAction = undefined;
});

const send = (method: string, url: string, body?: unknown) =>
	fetch(url, {
		method,
		headers: { 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
const post = (url: string, body: unknown) => send('POST', url, body);
const stored = (id: number) => panel.getEm().fork().findOne(Ticket, { id }) as Promise<any>;

async function createTicket(body: Record<string, unknown>): Promise<number> {
	const res = await post(`${api}/tickets`, body);
	expect(res.status).toBe(201);
	return (await res.json()).data.id;
}

describe('fields the form does not let the client set', () => {
	it('drops disabled, read-only and hidden fields on create; keeps dehydrated(true)', async () => {
		const id = await createTicket({
			title: 'One',
			status: 'approved',
			salary: 999999,
			secret: 'x',
			tenant: 'a',
		});
		const row = await stored(id);
		expect(row.status).toBeNull();
		expect(row.salary).toBeNull();
		expect(row.secret).toBeNull();
		expect(row.tenant).toBe('a');
	});

	it('a locked field cannot unlock another one (conditions read the stored value of locked fields)', async () => {
		const id = await createTicket({ title: 'Locked', amount: '10', tenant: 'a' });
		const em = panel.getEm().fork();
		await em.nativeUpdate(Ticket, { id }, { status: 'approved' });

		await post(`${api}/tickets/update/${id}`, { amount: '999' });
		expect((await stored(id)).amount).toBe('10');

		// status is disabled, so its submitted value must not re-open amount
		await post(`${api}/tickets/update/${id}`, { status: 'draft', amount: '999' });
		const row = await stored(id);
		expect(row.status).toBe('approved');
		expect(row.amount).toBe('10');
	});

	it('a value for a field the form does not have cannot unlock another one', async () => {
		const id = await createTicket({ title: 'Hidden', amount: '10', tenant: 'a' });
		await panel.getEm().fork().nativeUpdate(Ticket, { id }, { status: 'approved' });
		state.removedFields.add('status');

		await post(`${api}/tickets/update/${id}`, { status: 'draft', amount: '999' });
		expect((await stored(id)).amount).toBe('10');

		// Still editable when the stored status allows it, whatever is sent
		await panel.getEm().fork().nativeUpdate(Ticket, { id }, { status: 'draft' });
		await post(`${api}/tickets/update/${id}`, { status: 'approved', amount: '20' });
		const row = await stored(id);
		expect(row.amount).toBe('20');
		expect(row.status).toBe('draft');
	});

	it('a lock on the foreign key reads the real parent when a related record is created', async () => {
		const { id: project } = (await (await post(`${api}/projects`, { name: 'Budgeted' })).json()).data;
		const budget = async (url: string, parentId?: number) => {
			const res = await post(`${api}${url}`, { title: 'B', budget: '5', parentId });
			expect(res.status).toBe(201);
			return (await stored((await res.json()).data.id)).budget;
		};
		expect(await budget(`/projects/${project}/relations/tickets`, project)).toBe('5');
		expect(await budget(`/projects/${project}/relations/tickets`)).toBe('5');
		expect(await budget('/tickets', project)).toBeNull();
	});

	it('evaluates conditional locks per operation (editable on create, locked on edit)', async () => {
		const id = await createTicket({ title: 'Two', code: 'C1', tenant: 'a' });
		expect((await stored(id)).code).toBe('C1');
		expect((await post(`${api}/tickets/update/${id}`, { code: 'C2', status: 'approved' })).status).toBe(200);
		const row = await stored(id);
		expect(row.code).toBe('C1');
		expect(row.status).toBeNull();
	});

	it('drops fields a formSchemaFilter marks read-only or removes, and does not answer removed ones', async () => {
		const id = await createTicket({ title: 'Three', priority: 'low', ref: 'r1', tenant: 'a' });
		state.readOnlyFields.add('priority');
		state.removedFields.add('ref');
		const res = await post(`${api}/tickets/update/${id}`, { title: 'Three b', priority: 'high', ref: 'r2' });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data.ref).toBeUndefined();
		const row = await stored(id);
		expect(row.title).toBe('Three b');
		expect(row.priority).toBe('low');
		expect(row.ref).toBe('r1');
	});

	it('reports the changed form fields to afterUpdate', async () => {
		const id = await createTicket({ title: 'Four', priority: 'low', tenant: 'a' });
		await post(`${api}/tickets/update/${id}`, { title: 'Four b', priority: 'low' });
		expect(state.lastChanges).toEqual({ title: { from: 'Four', to: 'Four b' } });
	});
});

describe('value types', () => {
	it('refuses an object in a hidden input or a text input', async () => {
		expect((await post(`${api}/tickets`, { title: 'T', ref: { name: 'nested' } })).status).toBe(400);
		expect((await post(`${api}/tickets`, { title: { $gt: '' } })).status).toBe(400);
	});

	it('refuses a select value outside its fixed options', async () => {
		expect((await post(`${api}/tickets`, { title: 'T', priority: 'urgent' })).status).toBe(400);
		expect((await post(`${api}/tickets`, { title: 'T', priority: 'high', tenant: 'a' })).status).toBe(201);
	});
});

describe('update and delete follow the find hooks and dataFilter', () => {
	it('refuses an update the dataFilter hook does not allow', async () => {
		const id = await createTicket({ title: 'Locked', tenant: 'a' });
		state.lockedTitles.add('Locked');
		expect((await post(`${api}/tickets/update/${id}`, { title: 'Changed' })).status).toBe(403);
		expect((await stored(id)).title).toBe('Locked');
	});

	it('cannot update a record the find hook hides (another tenant)', async () => {
		const id = await createTicket({ title: 'Other tenant', tenant: 'b' });
		expect((await post(`${api}/tickets/update/${id}`, { title: 'Changed' })).status).toBe(404);
		expect((await stored(id)).title).toBe('Other tenant');
	});

	it('deletes only records the user can open, and refuses when dataFilter refuses one', async () => {
		const mine = await createTicket({ title: 'Mine', tenant: 'a' });
		const theirs = await createTicket({ title: 'Theirs', tenant: 'b' });
		const res = await post(`${api}/tickets/bulk-delete`, { ids: [mine, theirs] });
		expect(res.status).toBe(200);
		expect(await stored(mine)).toBeNull();
		expect(await stored(theirs)).not.toBeNull();

		const locked = await createTicket({ title: 'Keep', tenant: 'a' });
		state.lockedTitles.add('Keep');
		expect((await post(`${api}/tickets/bulk-delete`, { ids: [locked] })).status).toBe(403);
		expect(await stored(locked)).not.toBeNull();
	});
});

describe('actions', () => {
	it('refuses an action the table does not declare', async () => {
		const id = await createTicket({ title: 'A1', tenant: 'a' });
		const res = await post(`${api}/tickets/actions`, { action: 'secretAction', data: { recordIds: [id] } });
		expect(res.status).toBe(403);
		expect(state.lastAction).toBeUndefined();
	});

	it("validates the action's form data and passes only its fields", async () => {
		const id = await createTicket({ title: 'A2', tenant: 'a' });
		const missing = await post(`${api}/tickets/actions`, { action: 'close', data: { recordIds: [id] } });
		expect(missing.status).toBe(400);
		const tooLong = await post(`${api}/tickets/actions`, {
			action: 'close',
			data: { recordIds: [id], formData: { reason: 'much too long' } },
		});
		expect(tooLong.status).toBe(400);
		const ok = await post(`${api}/tickets/actions`, {
			action: 'close',
			data: { recordIds: [id], formData: { reason: 'done', extra: 1 } },
		});
		expect(ok.status).toBe(200);
		expect(state.lastAction.formData).toEqual({ reason: 'done' });
		expect(state.lastAction.records.map((r: any) => r.title)).toEqual(['A2']);
	});

	it('runs only on records the user can open and may run actions on', async () => {
		const theirs = await createTicket({ title: 'B other', tenant: 'b' });
		expect(
			(await post(`${api}/tickets/actions`, { action: 'archive', data: { recordIds: [theirs] } })).status,
		).toBe(404);
		const locked = await createTicket({ title: 'B locked', tenant: 'a' });
		state.lockedTitles.add('B locked');
		expect(
			(await post(`${api}/tickets/actions`, { action: 'archive', data: { recordIds: [locked] } })).status,
		).toBe(403);
		expect(state.lastAction).toBeUndefined();
	});
});

describe('relation create', () => {
	it('sets the foreign key itself, with no field for it in the related form', async () => {
		const project = (await (await post(`${api}/projects`, { name: 'P' })).json()).data.id;
		const res = await post(`${api}/projects/${project}/relations/tickets`, {
			title: 'Child',
			tenant: 'a',
			parentId: 999,
		});
		expect(res.status).toBe(201);
		const id = (await res.json()).data.id;
		expect((await stored(id)).parentId).toBe(project);
	});
});

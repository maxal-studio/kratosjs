import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	Action,
	BaseResource,
	BulkAction,
	CustomFilter,
	FormBuilder,
	numberConstraint,
	Panel,
	QueryBuilderFilter,
	SelectInput,
	SelectFilter,
	TableBuilder,
	TextColumn,
	TextInput,
	textConstraint,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * What a user may not read must not come out another way: the schema of a page they may not open
 * (with the rows its filters look up), and a filter or the sort on a column hidden from them.
 */
const key = { type: 'integer', primary: true, autoincrement: true };
const text = { type: 'string', nullable: true };
const Team = new EntitySchema<any>({ name: 'TrTeam', properties: { id: key, name: text, code: text } as any });
const Staff = new EntitySchema<any>({
	name: 'TrStaff',
	properties: {
		id: key,
		name: text,
		salary: { type: 'integer', nullable: true },
		grade: text,
		note: text,
		secret: text,
		team: { kind: 'm:1', entity: () => Team, nullable: true },
	} as any,
});

let lookups = 0;
const lookUp = async () => {
	lookups++;
	return { looked: 'Looked up' };
};

class TeamResource extends BaseResource {
	static slug = 'teams';
	static entity = Team;
	static form = () => FormBuilder.make().schema([TextInput.make('name')]);
	static table = () => TableBuilder.make().columns([TextColumn.make('name')]);
	static relations = () => [{ name: 'staff', resource: StaffResource, foreignKey: 'team' }] as any;
}
class StaffResource extends BaseResource {
	static slug = 'staff';
	static entity = Staff;
	static form = () =>
		FormBuilder.make().schema([
			TextInput.make('name'),
			TextInput.make('note'),
			SelectInput.make('grade').options(lookUp as any),
		]);
	static table = () =>
		TableBuilder.make()
			.columns([
				TextColumn.make('name').sortable(),
				TextColumn.make('rank').sortUsing('salary'),
				TextColumn.make('salary').sortable(),
				TextColumn.make('grade'),
				TextColumn.make('team.name'),
				TextColumn.make('team.code'),
			])
			.populate([{ path: 'team', select: 'name code' }])
			.defaultSort('salary', 'desc')
			.filters([
				SelectFilter.make('name').options({ Ann: 'Ann' }),
				SelectFilter.make('salary').options({ 900: '900' }),
				SelectFilter.make('grade').options(lookUp as any),
				SelectFilter.make('note').options({ n: 'n' }),
				SelectFilter.make('secret').options({ s: 's' }),
				SelectFilter.make('team->code').options({ A: 'A' }),
				CustomFilter.make('team').component('TeamFilter'),
				QueryBuilderFilter.make('advanced').constraints([
					textConstraint('name', 'Name'),
					numberConstraint('salary', 'Salary'),
				]),
				QueryBuilderFilter.make('pay').constraints([numberConstraint('salary', 'Salary')]),
			])
			.actions([Action.make('check')])
			.bulkActions([BulkAction.make('export')]);
}

const ALL = { canCreate: true, canEdit: true, canDelete: true, canView: true };
const NONE = { canCreate: false, canEdit: false, canDelete: false, canView: false };
let rights = ALL;
let hidden: string[] = [];
let hiddenFields: string[] = [];

const adapter = new InMemoryHttpAdapter();
const call = async (path: string, body?: unknown) => {
	const res = await fetch(`http://127.0.0.1:${adapter.getPort()}/kratosjs/api${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const answer = await res.text();
	return { status: res.status, body: answer.startsWith('{') ? JSON.parse(answer) : answer };
};
const names = (rows: any[]) => rows.map(row => row.name);
const list = async (body: unknown) => names((await call('/staff/list', body)).body.data);
const rule = (field: string, value: unknown, dataType = 'number') => [
	{ type: field, dataType, data: { operator: 'equals', settings: { field, value } } },
];

beforeAll(async () => {
	const panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm({ driver: SqliteDriver, dbName: ':memory:', entities: [Team, Staff], allowGlobalContext: true } as any, {
			migrate: false,
			updateSchema: true,
		})
		.resources([TeamResource, StaffResource]);
	panel.registerCapabilitiesFilterHook(async (capabilities, slug) => (slug === 'staff' ? rights : capabilities));
	panel.registerTableSchemaFilterHook(async (schema: any) => ({
		...schema,
		columns: schema.columns.filter((column: any) => !hidden.includes(column.name)),
	}));
	panel.registerFormSchemaFilterHook(async (schema: any) => ({
		...schema,
		components: schema.components.filter((field: any) => !hiddenFields.includes(field.name)),
	}));
	await panel.start(0);
	const em = panel.getEm().fork();
	const team = em.create(Team, { name: 'Red', code: 'A' });
	em.create(Staff, { name: 'Ann', salary: 900, grade: 'g', note: 'n', secret: 's', team });
	em.create(Staff, { name: 'Bob', salary: 100, grade: 'h', team });
	em.create(Staff, { name: 'Cid', salary: 500, grade: 'g', team });
	await em.flush();
});
afterAll(() => adapter.close());
beforeEach(() => {
	rights = ALL;
	hidden = [];
	hiddenFields = [];
	lookups = 0;
});

describe('the schemas of a resource a user has no rights on', () => {
	it('are refused as the list is, and nothing is looked up for them', async () => {
		rights = NONE;
		const refused = await call('/staff/list', {});
		expect(refused.status).toBe(403);
		for (const path of ['/staff/schema/table', '/staff/schema/form']) {
			const { status, body } = await call(path);
			expect({ path, status, message: body.message }).toEqual({
				path,
				status: 403,
				message: refused.body.message,
			});
			expect(JSON.stringify(body)).not.toMatch(/Looked up|salary/);
		}
		expect(lookups).toBe(0);
	});

	it('a user who may only create gets the form, and a table with nothing in it', async () => {
		rights = { ...NONE, canCreate: true };
		const form = await call('/staff/schema/form');
		expect(form.status).toBe(200);
		expect(form.body.schema.components.map((field: any) => field.name)).toEqual(['name', 'note', 'grade']);
		expect(form.body.schema.actions ?? []).toEqual([]);
		expect(form.body.schema.viewColumns).toBeUndefined();

		lookups = 0;
		const table = await call('/staff/schema/table');
		expect(table.status).toBe(200);
		expect(table.body).toMatchObject({ canCreate: true, canView: false });
		expect(table.body.schema.columns).toEqual([]);
		expect(JSON.stringify(table.body)).not.toMatch(/salary|Looked up|check|export/);
		expect(lookups).toBe(0);
	});

	it('a user who may read gets both', async () => {
		rights = { ...NONE, canView: true };
		expect((await call('/staff/schema/form')).status).toBe(200);
		const { status, body } = await call('/staff/schema/table');
		expect(status).toBe(200);
		expect(JSON.stringify(body)).toContain('Looked up');
	});
});

describe('a column hidden from a user', () => {
	const one = ['rank', 'salary', 'grade', 'team.name', 'team.code'];
	const filtersOf = async () => {
		const { schema } = (await call('/staff/schema/table')).body;
		return {
			filters: schema.filters.map((filter: any) => filter.name),
			constraints: schema.filters.flatMap((filter: any) => (filter.constraints ?? []).map((c: any) => c.name)),
			defaultSort: schema.defaultSort,
		};
	};

	it('nothing changes for a user who sees every column', async () => {
		expect(await filtersOf()).toEqual({
			filters: ['name', 'salary', 'grade', 'note', 'secret', 'team->code', 'team', 'advanced', 'pay'],
			constraints: ['name', 'salary', 'salary'],
			defaultSort: { column: 'salary', direction: 'desc' },
		});
		expect(await list({ filters: { salary: 900 } })).toEqual(['Ann']);
		expect(await list({ sort: 'salary', sortDirection: 'asc' })).toEqual(['Bob', 'Cid', 'Ann']);
	});

	it('is in no filter, constraint or default sort of the schema, nor are its options looked up', async () => {
		hidden = one;
		expect(await filtersOf()).toEqual({
			// (`note` is a field of the form, `secret` one the app offers without showing it)
			filters: ['name', 'note', 'secret', 'advanced'],
			constraints: ['name'],
			defaultSort: undefined,
		});
		expect(lookups).toBe(0);
	});

	it.each([
		['/staff/list', {}],
		['/teams/1/relations/staff/list', {}],
	])('cannot be filtered by, whatever is sent to %s', async (path, base) => {
		hidden = one;
		for (const query of [
			{ filters: { salary: 900 } },
			{ filters: { grade: 'g' } },
			{ filters: { 'team->code': 'A' } },
			{ filters: { team: { code: 'A' } } },
			{ queryBuilders: { advanced: rule('salary', 900) } },
			{ queryBuilders: { pay: rule('salary', 900) } },
		]) {
			const { status } = await call(path, { ...base, ...query });
			expect({ query, status }).toEqual({ query, status: 400 });
		}
		const { status, body } = await call(path, { ...base, filters: { name: 'Ann' } });
		expect(status).toBe(200);
		expect(names(body.data)).toEqual(['Ann']);
	});

	it('a custom filter on a relation may not reach a hidden field of it', async () => {
		hidden = ['team.code'];
		expect((await call('/staff/list', { filters: { team: { code: 'A' } } })).status).toBe(400);
		expect((await call('/staff/list', { filters: { team: { name: 'Red' } } })).status).toBe(200);
	});

	it('the list still opens in the default order, which cannot be chosen or turned round', async () => {
		hidden = one;
		for (const query of [{}, { sort: 'salary', sortDirection: 'asc' }, { sort: 'salary', sortDirection: 'desc' }]) {
			expect(await list(query)).toEqual(['Ann', 'Cid', 'Bob']);
		}
		const related = (await call('/teams/1/relations/staff/list', { sort: 'salary', sortDirection: 'asc' })).body;
		expect(names(related.data)).toEqual(['Ann', 'Cid', 'Bob']);
		expect(await list({ sort: 'name', sortDirection: 'desc' })).toEqual(['Cid', 'Bob', 'Ann']);
	});

	it('a shown column that sorts by it cannot be sorted', async () => {
		hidden = ['salary'];
		const { schema } = (await call('/staff/schema/table')).body;
		expect(schema.columns.find((column: any) => column.name === 'rank').sortable).toBe(false);
		expect(await list({ sort: 'salary', sortDirection: 'asc' })).toEqual(['Ann', 'Cid', 'Bob']);
		expect(await list({ sort: 'rank', sortDirection: 'asc' })).toEqual(['Ann', 'Cid', 'Bob']);
	});

	it('a filter on a field of the form goes with the field', async () => {
		expect((await call('/staff/list', { filters: { note: 'n' } })).status).toBe(200);
		hiddenFields = ['note'];
		expect((await filtersOf()).filters).not.toContain('note');
		expect((await call('/staff/list', { filters: { note: 'n' } })).status).toBe(400);
	});
});

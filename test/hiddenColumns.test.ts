import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	BaseResource,
	CustomFilter,
	FormBuilder,
	numberConstraint,
	Panel,
	QueryBuilderFilter,
	SelectFilter,
	SelectInput,
	TableBuilder,
	TextColumn,
	TextInput,
	textConstraint,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * The ways around a hidden column: a field has more names than one (`payCode`, `pay_code`), a path
 * can lead back to it, and other columns search and sort by it. And what must stay for the user.
 */
const key = { type: 'integer', primary: true, autoincrement: true };
const text = { type: 'string', nullable: true };
const number = { type: 'integer', nullable: true };
const Address = new EntitySchema<any>({
	name: 'HcAddress',
	embeddable: true,
	properties: { city: text, street: text } as any,
});
const Team = new EntitySchema<any>({
	name: 'HcTeam',
	properties: {
		id: key,
		name: text,
		region: text,
		payCode: text,
		staff: { kind: '1:m', entity: () => Staff, mappedBy: 'team' },
	} as any,
});
const Staff: EntitySchema<any> = new EntitySchema<any>({
	name: 'HcStaff',
	properties: {
		id: key,
		name: text,
		salary: number,
		points: number,
		nick: text,
		meta: { type: 'json', nullable: true },
		address: { kind: 'embedded', entity: () => Address, prefix: 'address_', nullable: true },
		manager: { kind: 'm:1', entity: () => Staff, nullable: true },
		teamId: { type: 'integer', fieldName: 'team_id', persist: false, nullable: true },
		team: { kind: 'm:1', entity: () => Team, nullable: true },
		formerTeam: { kind: 'm:1', entity: () => Team, nullable: true },
	} as any,
});

const columnsOnly = (slug: string, table: () => TableBuilder) =>
	class extends BaseResource {
		static slug = slug;
		static recordTitleAttribute = 'nick';
		static entity = Staff;
		static table = table;
	};
const resource = (slug: string, table: () => TableBuilder) =>
	class extends columnsOnly(slug, table) {
		static form = () => FormBuilder.make().schema([TextInput.make('name'), SelectInput.make('team').options({})]);
	};
class Loaded {}
const team = [{ path: 'team', select: 'name region payCode' }];
const underpaid = {
	type: 'salary',
	dataType: 'number',
	data: { operator: 'greaterThan', settings: { field: 'salary', value: 50 } },
} as any;
const named = {
	type: 'name',
	dataType: 'text',
	data: { operator: 'equals', settings: { field: 'name', value: 'Ann' } },
} as any;
const resources = [
	resource('related', () =>
		TableBuilder.make()
			.columns([
				TextColumn.make('name'),
				TextColumn.make('salary'),
				TextColumn.make('team.name'),
				TextColumn.make('team.payCode'),
			])
			.populate(team)
			.filters([
				CustomFilter.make('team').component('TeamFilter'),
				CustomFilter.make('formerTeam').component('TeamFilter'),
				SelectFilter.make('team->name').options({ Red: 'Red' }),
			]),
	),
	resource('rules', () =>
		TableBuilder.make()
			.columns([TextColumn.make('name'), TextColumn.make('salary')])
			.filters([
				QueryBuilderFilter.make('advanced')
					.constraints([textConstraint('name', 'Name'), numberConstraint('salary', 'Salary')])
					.default([
						named,
						underpaid,
						{ type: 'or', data: { groups: [{ rules: [named] }, { rules: [underpaid] }] } },
					]),
				QueryBuilderFilter.make('pay')
					.constraints([textConstraint('name', 'Name'), numberConstraint('salary', 'Salary')])
					.default([underpaid]),
			]),
	),
	resource('unseen', () =>
		TableBuilder.make()
			.columns([
				TextColumn.make('name'),
				TextColumn.make('salary').hidden(),
				TextColumn.make('team.name'),
				TextColumn.make('team.payCode').hidden(),
			])
			.populate(team)
			.extraFields(['salary', 'team'])
			.filters([SelectFilter.make('salary').options({ 900: '900' })]),
	),
	resource('shared', () =>
		TableBuilder.make().columns([
			TextColumn.make('name').searchable().searchUsing(['name', 'team->payCode']),
			TextColumn.make('band').sortUsing('points'),
			TextColumn.make('pay').sortUsing('points'),
			TextColumn.make('salary').sortable(),
			TextColumn.make('team.payCode'),
		]),
	),
	resource('loaded', () =>
		TableBuilder.make()
			.columns(
				['name', 'salary', 'team.name', 'team.payCode', 'formerTeam.name', 'manager.name'].map(name =>
					TextColumn.make(name),
				),
			)
			.populate([{ path: 'team' }, { path: 'formerTeam' }, { path: 'manager', populate: { path: 'formerTeam' } }])
			.extraFields(['team', 'formerTeam', 'manager']),
	),
	resource('alike', () =>
		TableBuilder.make()
			.columns([
				TextColumn.make('display').sortUsing('name').searchable().searchUsing(['name', 'nick']),
				TextColumn.make('manager.name'),
				TextColumn.make('team'),
				TextColumn.make('team.name'),
				TextColumn.make('teamId'),
			])
			.populate([{ path: 'team' }, { path: 'manager' }])
			.extraFields(['name'])
			.filters([
				SelectFilter.make('name').options({ Ann: 'Ann' }),
				SelectFilter.make('team').options({ 1: 'Red' }),
				SelectFilter.make('formerTeam->name').options({ Red: 'Red' }),
				QueryBuilderFilter.make('advanced').constraints([textConstraint('name', 'Name')]),
			]),
	),
	class extends columnsOnly('page', () =>
		TableBuilder.make()
			.columns([
				TextColumn.make('name'),
				TextColumn.make('salary'),
				TextColumn.make('nick').hidden(),
				TextColumn.make('formerTeam'),
				TextColumn.make('team.name').hidden(),
				TextColumn.make('meta.id'),
				TextColumn.make('address.street'),
			])
			.populate([{ path: 'team' }, { path: 'formerTeam' }, { path: 'manager' }])
			.extraFields(['manager'])
			.filters([
				CustomFilter.make('meta').component('MetaFilter'),
				CustomFilter.make('manager').component('StaffFilter'),
				SelectFilter.make('address_street').options({ Main: 'Main' }),
				SelectFilter.make('address_city').options({ Rome: 'Rome' }),
			]),
	) {
		static recordTitleAttribute = ((row: any) => `${row.name}/${row.manager?.name}/${row.manager?.salary}`) as any;
		static hooks = () =>
			({
				beforeList: [
					({ input }: any) => {
						if (input.params.search !== 'own search') return;
						input.params.searchFields = [];
						input.params.scope = { name: 'Bob' };
					},
				],
				afterList: [
					({ output }: any) => {
						for (const row of output.records)
							if (row.manager) row.manager = Object.assign(new Loaded(), row.manager);
					},
				],
			}) as any;
	},
	columnsOnly('grouped', () =>
		TableBuilder.make()
			.grouping({
				by: ['name'],
				metrics: [
					{ name: 'total', op: 'sum', field: 'salary' },
					{ name: 'people', op: 'count' },
					{ name: 'each', op: 'ratio', numerator: 'total', denominator: 'people' },
				],
			})
			.columns(['name', 'total', 'people', 'each'].map(name => TextColumn.make(name))),
	),
	resource('searched', () =>
		TableBuilder.make()
			.columns([TextColumn.make('name'), TextColumn.make('nick').searchable(), TextColumn.make('teamId')])
			.searchable()
			.filters([SelectFilter.make('team').options({ 1: 'Red' })]),
	),
];

let hidden: string[] = [];
let hiddenFormFields: string[] = [];
let how: 'remove' | 'mark' | 'change' = 'remove';
const adapter = new InMemoryHttpAdapter();
const call = async (path: string, body?: unknown) => {
	const res = await fetch(`http://127.0.0.1:${adapter.getPort()}/kratosjs/api${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: (await res.json()) as any };
};
const list = async (slug: string, query: unknown = {}) => {
	const { status, body } = await call(`/${slug}/list`, query);
	return status === 200 ? body.data.map((row: any) => row.name) : status;
};
const filtersOf = async (slug: string) => (await call(`/${slug}/schema/table`)).body.schema.filters ?? [];

beforeAll(async () => {
	const panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{
				driver: SqliteDriver,
				dbName: ':memory:',
				entities: [Address, Team, Staff],
				allowGlobalContext: true,
			} as any,
			{
				migrate: false,
				updateSchema: true,
			},
		)
		.resources(resources as any);
	panel.registerTableSchemaFilterHook(async (schema: any) => {
		if (how === 'change') {
			for (const column of schema.columns) if (hidden.includes(column.name)) column.hidden = true;
			return schema;
		}
		const columns =
			how === 'mark'
				? schema.columns.map((c: any) => (hidden.includes(c.name) ? { ...c, hidden: true } : c))
				: schema.columns.filter((c: any) => !hidden.includes(c.name));
		return { ...schema, columns };
	});
	panel.registerFormSchemaFilterHook(async (schema: any) => ({
		...schema,
		components: schema.components.filter((field: any) => !hiddenFormFields.includes(field.name)),
	}));
	await panel.start(0);
	const em = panel.getEm().fork();
	const red = em.create(Team, { name: 'Red', region: 'North', payCode: 'P1' });
	const blue = em.create(Team, { name: 'Blue', region: 'South', payCode: 'P2' });
	const ann = em.create(Staff, {
		name: 'Ann',
		nick: 'Annie',
		meta: { id: 'J1', kind: 'k' },
		address: { city: 'Rome', street: 'Main' },
		salary: 900,
		points: 1,
		team: red,
		formerTeam: blue,
	});
	em.create(Staff, { name: 'Bob', salary: 100, points: 3, team: blue, formerTeam: red, manager: ann });
	em.create(Staff, { name: 'Cid', salary: 500, points: 2, team: blue, formerTeam: red });
	await em.flush();
});
afterAll(() => adapter.close());
beforeEach(() => {
	hidden = [];
	hiddenFormFields = [];
	how = 'remove';
});

describe('a custom filter on a relation', () => {
	it.each([
		['its name', { team: { payCode: 'P1' } }],
		['its database column', { team: { pay_code: 'P1' } }],
		['its database column in capitals', { team: { PAY_CODE: 'P1' } }],
		['a name the relation does not have', { team: { 'payCode ': 'P1' } }],
		['another relation to the same records', { formerTeam: { payCode: 'P2' } }],
		['a way there and back', { team: { staff: { team: { payCode: 'P1' } } } }],
		['a list', { team: [{ pay_code: 'P1' }] }],
	])('does not reach a hidden column of it by %s', async (_, filters) => {
		hidden = ['team.payCode'];
		expect(await list('related', { filters })).toBe(400);
	});

	it('does not lead back to a hidden column of the rows themselves', async () => {
		expect(await list('related', { filters: { team: { staff: { salary: 900 } } } })).toEqual(['Ann']);
		hidden = ['salary'];
		expect(await list('related', { filters: { team: { staff: { salary: 900 } } } })).toBe(400);
	});

	it('still filters by everything else', async () => {
		hidden = ['team.payCode', 'salary'];
		expect(await list('related', { filters: { team: { name: 'Red' } } })).toEqual(['Ann']);
		expect(await list('related', { filters: { team: { region: 'North' } } })).toEqual(['Ann']);
		expect(await list('related', { filters: { team: { id: 1 } } })).toEqual(['Ann']);
		expect(await list('related', { filters: { team: 1 } })).toEqual(['Ann']);
		expect(await list('related', { filters: { team: { staff: { name: 'Ann' } } } })).toEqual(['Ann']);
	});
});

describe('the filters of a relation', () => {
	const names = async () => (await filtersOf('related')).map((filter: any) => filter.name);

	it('stay when one of its columns is shown, though the form hides the relation', async () => {
		hidden = ['team.payCode'];
		hiddenFormFields = ['team'];
		expect(await names()).toEqual(['team', 'formerTeam', 'team->name']);
		expect(await list('related', { filters: { team: 1 } })).toEqual(['Ann']);
		expect(await list('related', { filters: { 'team->name': 'Red' } })).toEqual(['Ann']);
	});

	it('go with its last column, unless the form shows the relation', async () => {
		hidden = ['team.payCode', 'team.name'];
		expect(await names()).toEqual(['team', 'formerTeam']);
		hiddenFormFields = ['team'];
		expect(await names()).toEqual(['formerTeam']);
	});
});

it('the default rules of a query builder lose those on a hidden column', async () => {
	hidden = ['salary'];
	const [advanced, pay] = await filtersOf('rules');
	expect(advanced.default).toEqual([named]);
	expect(pay.default).toBeUndefined();
	expect(await list('rules', { queryBuilders: { advanced: advanced.default } })).toEqual(['Ann']);
});

it('a column declared hidden() counts as hidden when the hook takes it away', async () => {
	const rowOf = async () => (await call('/unseen/list', {})).body.data.find((row: any) => row.name === 'Ann');
	expect(await rowOf()).toMatchObject({ salary: 900, 'team.payCode': 'P1', team: { payCode: 'P1' } });
	expect(await list('unseen', { filters: { salary: 900 } })).toEqual(['Ann']);
	hidden = ['salary', 'team.payCode'];
	const row = await rowOf();
	expect(row['team.name']).toBe('Red');
	expect(JSON.stringify(row)).not.toMatch(/900|P1/);
	expect(await filtersOf('unseen')).toEqual([]);
	expect(await list('unseen', { filters: { salary: 900 } })).toBe(400);
});

describe('a shown column', () => {
	it('does not search in a hidden one', async () => {
		expect(await list('shared', { search: 'P1' })).toEqual(['Ann']);
		hidden = ['team.payCode'];
		expect(await list('shared', { search: 'P1' })).toEqual([]);
		expect(await list('shared', { search: 'Ann' })).toEqual(['Ann']);
	});

	it('does not sort by the field a hidden one sorts by', async () => {
		expect(await list('shared', { sort: 'points', sortDirection: 'desc' })).toEqual(['Bob', 'Cid', 'Ann']);
		hidden = ['pay'];
		expect(await list('shared', { sort: 'points', sortDirection: 'desc' })).toEqual(['Ann', 'Bob', 'Cid']);
	});
});

it.each(['remove', 'mark', 'change'] as const)('a hook may %s the column', async way => {
	how = way;
	hidden = ['salary'];
	const { schema } = (await call('/shared/schema/table')).body;
	expect(schema.columns.map((column: any) => column.name)).toEqual(['name', 'band', 'pay', 'team.payCode']);
	expect(JSON.stringify((await call('/shared/list', {})).body.data)).not.toMatch(/900/);
	expect(await list('shared', { sort: 'salary', sortDirection: 'desc' })).toEqual(['Ann', 'Bob', 'Cid']);
	// (what the hook changed for one user is not there for the next)
	hidden = [];
	expect(await list('shared', { sort: 'salary', sortDirection: 'desc' })).toEqual(['Ann', 'Cid', 'Bob']);
});

describe('a loaded relation', () => {
	const bob = async () => (await call('/loaded/list', {})).body.data.find((row: any) => row.name === 'Bob');

	it.each([
		['the field of the row itself', ['salary'], /900/],
		['the field of another relation', ['team.payCode'], /P1|P2/],
	])('does not carry %s that is hidden', async (_, columns, value) => {
		expect(JSON.stringify(await bob())).toMatch(value);
		hidden = columns;
		const row = await bob();
		expect(JSON.stringify(row)).not.toMatch(value);
		expect(row).toMatchObject({
			'team.name': 'Blue',
			'manager.name': 'Ann',
			formerTeam: { id: 1, name: 'Red', region: 'North' },
			manager: { id: 1, name: 'Ann', points: 1, formerTeam: { name: 'Blue' } },
		});
	});
});

describe('what a hidden column does not take along', () => {
	const names = async () => (await filtersOf('alike')).map((filter: any) => filter.name);
	const all = ['name', 'team', 'formerTeam->name', 'advanced'];

	it("a relation's name leaves the row's own name alone", async () => {
		hidden = ['manager.name'];
		expect(await names()).toEqual(all);
		expect(await list('alike', { filters: { name: 'Ann' } })).toEqual(['Ann']);
		expect(await list('alike', { queryBuilders: { advanced: [named] } })).toEqual(['Ann']);
		expect(await list('alike', { search: 'Annie' })).toEqual(['Ann']);
		expect(await list('alike', { sort: 'name', sortDirection: 'desc' })).toEqual(['Cid', 'Bob', 'Ann']);
	});

	it('and the same field of another relation', async () => {
		hidden = ['team', 'teamId', 'team.name'];
		hiddenFormFields = ['team'];
		expect(await names()).toEqual(['name', 'formerTeam->name', 'advanced']);
		expect(await list('alike', { filters: { 'formerTeam->name': 'Blue' } })).toEqual(['Ann']);
	});

	it('nor a relation of which another column is shown', async () => {
		hidden = ['team', 'teamId'];
		expect(await names()).toEqual(all);
		expect(await list('alike', { filters: { team: 1 } })).toEqual(['Ann']);
	});
});

it('two properties on one database column are one field', async () => {
	expect(await list('searched', { filters: { team: 1 } })).toEqual(['Ann']);
	hidden = ['teamId'];
	expect(await list('searched', { filters: { team: 1 } })).toBe(400);
});

it('there is no search box when every column it looks in is hidden', async () => {
	const isOffered = async () => (await call('/searched/schema/table')).body.schema.searchable;
	expect(await isOffered()).toBe(true);
	hidden = ['nick'];
	expect(await isOffered()).toBe(false);
});

it('the title in the answer to a save does not tell a hidden field', async () => {
	const save = async () => (await call('/searched/update/1', { name: 'Ann' })).body.metadata;
	expect((await save())?.recordTitle).toBe('Annie');
	hidden = ['nick'];
	expect((await save())?.recordTitle).toBeUndefined();
});

describe('a resource whose records show the columns', () => {
	const recordOf = async (id: number) => (await call(`/page/${id}?view=1`)).body;

	it('keeps on its page what a column declared hidden() does not take from another relation', async () => {
		expect((await recordOf(2)).data.formerTeam).toMatchObject({ name: 'Red' });
	});

	it('has no hidden field of a related record in its title', async () => {
		expect((await recordOf(2)).metadata.recordTitle).toBe('Bob/Ann/900');
		hidden = ['salary'];
		expect((await recordOf(2)).metadata.recordTitle).toBe('Bob/Ann/undefined');
	});

	it('nor in a relation that a hook replaced with an object of its own', async () => {
		const rows = async () => JSON.stringify((await call('/page/list', {})).body.data);
		expect(await rows()).toMatch(/"manager":\{[^}]*"salary":900/);
		hidden = ['salary'];
		expect(await rows()).toMatch(/"manager":\{[^}]*"name":"Ann"/);
		expect(await rows()).not.toMatch(/900/);
	});

	it('an `id` inside a JSON value is no key of a record', async () => {
		expect(await list('page', { filters: { manager: { meta: { id: 'J1' } } } })).toEqual(['Bob']);
		hidden = ['meta.id'];
		expect(await list('page', { filters: { meta: { id: 'J1' } } })).toBe(400);
		expect(await list('page', { filters: { manager: { meta: { id: 'J1' } } } })).toBe(400);
		expect(await list('page', { filters: { manager: { id: 1 } } })).toEqual(['Bob']);
		expect(JSON.stringify((await call('/page/list', {})).body.data)).not.toMatch(/J1/);
	});

	it('a field of an embedded object is the same by its column', async () => {
		expect(await list('page', { filters: { address_street: 'Main' } })).toEqual(['Ann']);
		hidden = ['address.street'];
		expect(await list('page', { filters: { address_street: 'Main' } })).toBe(400);
		expect(await list('page', { filters: { address_city: 'Rome' } })).toEqual(['Ann']);
	});

	it('a hook may still do its own search', async () => {
		expect(await list('page', { search: 'own search' })).toEqual(['Bob']);
	});
});

it('the metrics of a grouped table are named only to those who see their columns', async () => {
	const metrics = async () =>
		(await call('/grouped/schema/table')).body.schema.grouping.metrics.map((metric: any) => metric.name);
	const first = async () => (await call('/grouped/list', {})).body.data[0];
	expect(await metrics()).toEqual(['total', 'people', 'each']);
	expect(await first()).toMatchObject({ name: 'Ann', total: 900, people: 1, each: 900 });
	hidden = ['total'];
	expect(await metrics()).toEqual(['people']);
	expect(await first()).toMatchObject({ name: 'Ann', people: 1, each: 900 });
	expect(await first()).not.toHaveProperty('total');
});

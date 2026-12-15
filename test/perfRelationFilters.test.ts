import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema, MikroORM } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MikroOrmAdapter } from '../src';

/**
 * F10: a `relation->field` filter first loaded every matching related id, then filtered
 * by `$in` (one extra query, and an id list as long as the related table). On SQL the
 * condition now goes into the list query itself (a join; to-many relations through a
 * subquery), so a filtered list is the same two queries (rows + count) as any list.
 */
const Company = new EntitySchema<any>({
	name: 'Company',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		country: { type: 'string', nullable: true },
		people: { kind: '1:m', entity: () => 'Person', mappedBy: 'company' },
	} as any,
});

const Person = new EntitySchema<any>({
	name: 'Person',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		company: { kind: 'm:1', entity: () => 'Company', nullable: true },
	} as any,
});

const queries: string[] = [];
let orm: MikroORM;
let people: MikroOrmAdapter;
let companies: MikroOrmAdapter;

beforeAll(async () => {
	orm = await MikroORM.init({
		driver: SqliteDriver,
		dbName: ':memory:',
		entities: [Company, Person],
		allowGlobalContext: true,
		debug: ['query'],
		// eslint-disable-next-line no-control-regex
		logger: (message: string) => queries.push(message.replace(/\x1B\[[0-9;]*m/g, '')),
	});
	await orm.schema.create();
	const em = orm.em.fork();
	const [acme, globex, initech] = ['Acme', 'Globex', 'Initech'].map((name, i) =>
		em.create(Company, { name, country: i === 2 ? 'US' : 'DE' }),
	);
	for (const [name, company] of [
		['Ann', acme],
		['Bob', acme],
		['Cid', globex],
		['Dee', initech],
		['Eve', null],
	] as const) {
		em.create(Person, { name, company });
	}
	await em.flush();
	people = new MikroOrmAdapter(orm, Person);
	companies = new MikroOrmAdapter(orm, Company);
});

afterAll(async () => {
	await orm.close(true);
});

beforeEach(() => {
	queries.length = 0;
	orm.em.clear();
});

const selects = () => queries.filter(q => /^\[query\] select\b/i.test(q));

describe('relation filters (F10)', () => {
	it('a many-to-one filter is part of the list query', async () => {
		const result = await people.list({ filters: { 'company->name': 'Acme' }, sort: 'name' });
		expect(result.data.map(p => p.name)).toEqual(['Ann', 'Bob']);
		expect(result.pagination.total).toBe(2);
		expect(selects()).toHaveLength(2); // rows + count, no id pre-query
	});

	it('two filters on one relation both apply', async () => {
		const result = await people.list({
			filters: { 'company->country': 'DE', 'company->name': ['Globex', 'Initech'] },
		});
		expect(result.data.map(p => p.name)).toEqual(['Cid']);
	});

	it('query-builder rules on a relation, inside OR groups', async () => {
		const result = await people.list({
			sort: 'name',
			queryBuilders: {
				q: [
					{
						type: 'or',
						data: {
							groups: [
								{
									rules: [
										{
											type: 'x',
											dataType: 'text',
											data: {
												operator: 'contains',
												settings: { field: 'company->name', value: 'glo' },
											},
										},
									],
								},
								{
									rules: [
										{
											type: 'x',
											dataType: 'text',
											data: { operator: 'equals', settings: { field: 'name', value: 'Dee' } },
										},
									],
								},
							],
						},
					},
				] as any,
			},
		});
		expect(result.data.map(p => p.name)).toEqual(['Cid', 'Dee']);
		expect(selects()).toHaveLength(2);
	});

	it('a one-to-many filter pages and counts each parent once', async () => {
		const result = await companies.list({
			filters: { 'people->name': ['Ann', 'Bob', 'Cid'] },
			perPage: 1,
			sort: 'name',
		});
		expect(result.data.map(c => c.name)).toEqual(['Acme']);
		expect(result.pagination.total).toBe(2);
		expect(selects()).toHaveLength(2);
	});
});

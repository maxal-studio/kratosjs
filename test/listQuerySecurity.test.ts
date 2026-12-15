import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
	BaseResource,
	FormBuilder,
	Panel,
	QueryBuilderFilter,
	SelectFilter,
	TableBuilder,
	TextColumn,
	TextInput,
	textConstraint,
	type HookContext,
	type ResourceHooks,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * The list routes passed the client's filters, query-builder rules and sort
 * straight to the ORM: any column (a password hash, another entity's secret
 * through `rel->field`) could be probed with `$like` and the row count, any column
 * sorted, and `perPage` was unbounded. Populated relations came back as whole rows
 * (password hash included), and global search skipped the resource's list hooks.
 */
const Owner = new EntitySchema<any>({
	name: 'Owner',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		email: { type: 'string', nullable: true },
		password: { type: 'string', nullable: true },
		apiSecret: { type: 'string', nullable: true },
	} as any,
});

const Doc = new EntitySchema<any>({
	name: 'Doc',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		status: { type: 'string', nullable: true },
		tenant: { type: 'string', nullable: true },
		owner: { kind: 'm:1', entity: () => Owner, nullable: true },
	} as any,
});

const tenantScope = { tenant: 'a' };

class OwnerResource extends BaseResource {
	static slug = 'owners';
	static entity = Owner;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
}

class DocResource extends BaseResource {
	static slug = 'docs';
	static entity = Doc;
	static recordTitleAttribute = 'title';
	static globallySearchableAttributes = ['title'];
	static form() {
		return FormBuilder.make().schema([TextInput.make('title'), TextInput.make('status')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title').sortable(), TextColumn.make('status')])
			.populate([{ path: 'owner' }])
			.filters([
				SelectFilter.make('status').options({ open: 'Open', closed: 'Closed' }),
				QueryBuilderFilter.make('advanced').constraints([textConstraint('title', 'Title')]),
			])
			.tabs([
				{
					key: 'open',
					label: 'Open',
					queryBuilder: [
						{
							type: 'status',
							dataType: 'text',
							data: { operator: 'equals', settings: { field: 'status', value: 'open' } },
						},
					] as any,
				},
			]);
	}
	static hooks(): ResourceHooks {
		return {
			// The app scopes every list to the current tenant
			beforeList: [
				(ctx: HookContext) => {
					const params = ctx.input.params ?? {};
					ctx.input.params = {
						...params,
						filters: { ...(params.filters ?? {}), tenant: tenantScope.tenant },
					};
				},
			],
		};
	}
}

class SelectedOwnerDocResource extends DocResource {
	static slug = 'docs-selected';
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title')])
			.populate([{ path: 'owner', select: 'name' }]);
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
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Owner, Doc], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([OwnerResource, DocResource, SelectedOwnerDocResource]);
	await panel.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;

	const em = panel.getEm().fork();
	const owner = em.create(Owner, {
		name: 'Olive',
		email: 'olive@example.com',
		password: '$2b$10$abcdef',
		apiSecret: 'sk_live_A1',
	});
	for (let i = 0; i < 30; i++) {
		em.create(Doc, { title: `Doc ${i}`, status: i % 2 ? 'open' : 'closed', tenant: 'a', owner });
	}
	em.create(Doc, { title: 'Doc other tenant', status: 'open', tenant: 'b', owner });
	await em.flush();
});

afterAll(async () => {
	await adapter.close();
});

const post = (url: string, body: unknown) =>
	fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const list = (body: unknown, slug = 'docs') => post(`${api}/${slug}/list`, body);

describe('list filters', () => {
	it('accepts a declared filter with a plain value', async () => {
		const res = await list({ filters: { status: 'open' } });
		expect(res.status).toBe(200);
		expect((await res.json()).pagination.total).toBe(15);
	});

	it('refuses an undeclared column, an operator value, or a relation path', async () => {
		expect((await list({ filters: { tenant: 'b' } })).status).toBe(400);
		expect((await list({ filters: { status: { $like: 'o%' } } })).status).toBe(400);
		expect((await list({ filters: { 'owner->apiSecret': 'sk_live_A1' } })).status).toBe(400);
		expect((await list({ filters: { owner: { apiSecret: { $like: 'sk%' } } } })).status).toBe(400);
	});

	it('accepts the primary key, to load records by id', async () => {
		const res = await list({ filters: { id: [1, 2] } });
		expect(res.status).toBe(200);
		expect((await res.json()).data).toHaveLength(2);
	});

	it("accepts query-builder rules on the filter's own constraints only", async () => {
		const rule = (field: string) => [
			{ type: field, dataType: 'text', data: { operator: 'contains', settings: { field, value: 'Doc 1' } } },
		];
		expect((await list({ queryBuilders: { advanced: rule('title') } })).status).toBe(200);
		expect((await list({ queryBuilders: { advanced: rule('tenant') } })).status).toBe(400);
		expect((await list({ queryBuilders: { other: rule('title') } })).status).toBe(400);
	});

	it("accepts a tab's rules only when they are one of the table's tabs", async () => {
		const tab = (DocResource.table().toJSON() as any).tabs[0].queryBuilder;
		expect((await list({ queryBuilders: { __activeTab: tab } })).status).toBe(200);
		const forged = [
			{
				type: 'tenant',
				dataType: 'text',
				data: { operator: 'equals', settings: { field: 'tenant', value: 'b' } },
			},
		];
		expect((await list({ queryBuilders: { __activeTab: forged } })).status).toBe(400);
	});
});

describe('sort and paging', () => {
	it('ignores a sort on a column that is not sortable', async () => {
		const res = await list({ sort: 'tenant', sortDirection: 'desc' });
		expect(res.status).toBe(200);
		const sorted = await list({ sort: 'title', sortDirection: 'desc' });
		expect((await sorted.json()).data[0].title).toBe('Doc 9');
	});

	it('caps perPage and starts pages at 1', async () => {
		const body = await (await list({ perPage: 1e9, page: -5 })).json();
		expect(body.pagination.limit).toBe(100);
		expect(body.pagination.page).toBe(1);
	});
});

describe('populated relations', () => {
	it('never sends secret-looking fields of a related row', async () => {
		const row = (await (await list({ perPage: 1 })).json()).data[0];
		expect(row.owner.name).toBe('Olive');
		expect(row.owner.email).toBe('olive@example.com');
		expect(row.owner.password).toBeUndefined();
		expect(row.owner.apiSecret).toBeUndefined();
	});

	it('sends only the selected fields when populate has `select`', async () => {
		const row = (await (await list({ perPage: 1 }, 'docs-selected')).json()).data[0];
		expect(Object.keys(row.owner).sort()).toEqual(['_id', 'id', 'name']);
	});
});

describe('global search', () => {
	it("runs the resource's list hooks (an app's tenant scope)", async () => {
		const body = await (await post(`${api}/global-search`, { query: 'other tenant' })).json();
		expect(body.docs).toBeUndefined();
		const own = await (await post(`${api}/global-search`, { query: 'Doc 2' })).json();
		expect(own.docs.results.length).toBeGreaterThan(0);
		expect(own.docs.results[0].record.owner?.password).toBeUndefined(); // the key only
	});
});

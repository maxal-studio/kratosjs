import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Action, BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * The relation routes and global search skipped the checks the CRUD routes make:
 * a user who may not view a resource (capabilitiesFilter) or a record (dataFilter)
 * could list and create its related rows, and global search answered whole rows
 * (password hashes included) of any resource.
 */
const Team = new EntitySchema<any>({
	name: 'Team',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
	} as any,
});
const Member = new EntitySchema<any>({
	name: 'Member',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		password: { type: 'string', nullable: true },
		teamId: { type: 'number', nullable: true },
	} as any,
});

class MemberResource extends BaseResource {
	static slug = 'members';
	static entity = Member;
	static globallySearchableAttributes = ['name'];
	static form() {
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('teamId')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('name')])
			.headerActions([Action.make('exportCsv').exportsTo('csv')]);
	}
}

class TeamResource extends BaseResource {
	static slug = 'teams';
	static entity = Team;
	static globallySearchableAttributes = ['name'];
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static relations() {
		return [
			{
				name: 'members',
				resource: MemberResource,
				label: 'Member',
				pluralLabel: 'Members',
				localKey: 'id',
				foreignKey: 'teamId',
				relatedKey: 'id',
			},
		] as any;
	}
}

let panel: Panel;
let adapter: InMemoryHttpAdapter;
let api: string;
/** What the test's permission hooks allow, changed per test. */
const rules = { canViewTeams: true, canViewMembers: true, canCreateMembers: true, hiddenTeamName: '' };
/** Actions the test's action hook allows. */
const allowedActions = new Set(['edit']);

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Team, Member], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([TeamResource, MemberResource]);
	panel.registerCapabilitiesFilterHook((caps, slug) => ({
		...caps,
		canView: slug === 'teams' ? rules.canViewTeams : rules.canViewMembers,
		canCreate: slug === 'members' ? rules.canCreateMembers : caps.canCreate,
	}));
	panel.registerDataFilterHook(records => records.filter(r => r.name !== rules.hiddenTeamName));
	panel.registerActionAccessCheckHook(action => allowedActions.has(action));
	panel.registerExporter('csv', rows => ({
		content: JSON.stringify(rows),
		contentType: 'application/json',
		filename: 'x.csv',
	}));
	await panel.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
});

afterAll(async () => {
	await adapter.close();
});

const post = (url: string, body: unknown) =>
	fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function reset() {
	Object.assign(rules, { canViewTeams: true, canViewMembers: true, canCreateMembers: true, hiddenTeamName: '' });
}

describe('relation routes and global search follow resource access', () => {
	let teamId: number;
	let hiddenTeamId: number;

	beforeAll(async () => {
		teamId = (await (await post(`${api}/teams`, { name: 'Red' })).json()).data.id;
		hiddenTeamId = (await (await post(`${api}/teams`, { name: 'Secret' })).json()).data.id;
		const em = panel.getEm();
		const fork = em.fork();
		fork.create(Member, { name: 'Alice', password: '$2b$10$hash', teamId });
		fork.create(Member, { name: 'Bob', password: '$2b$10$hash', teamId: hiddenTeamId });
		await fork.flush();
	});

	it('lists related rows when allowed', async () => {
		reset();
		const res = await post(`${api}/teams/${teamId}/relations/members/list`, {});
		expect(res.status).toBe(200);
		expect((await res.json()).data.map((m: any) => m.name)).toEqual(['Alice']);
	});

	it('refuses when the user may not view the parent or the related resource', async () => {
		reset();
		rules.canViewTeams = false;
		expect((await post(`${api}/teams/${teamId}/relations/members/list`, {})).status).toBe(403);
		reset();
		rules.canViewMembers = false;
		expect((await post(`${api}/teams/${teamId}/relations/members/list`, {})).status).toBe(403);
	});

	it('refuses a parent record the data filter hides', async () => {
		reset();
		rules.hiddenTeamName = 'Secret';
		expect((await post(`${api}/teams/${hiddenTeamId}/relations/members/list`, {})).status).toBe(403);
		expect((await post(`${api}/teams/${hiddenTeamId}/relations/members`, { name: 'Eve' })).status).toBe(403);
	});

	it('refuses to create a related row without create access', async () => {
		reset();
		rules.canCreateMembers = false;
		expect((await post(`${api}/teams/${teamId}/relations/members`, { name: 'Eve' })).status).toBe(403);
		reset();
		expect((await post(`${api}/teams/${teamId}/relations/members`, { name: 'Eve' })).status).toBe(201);
	});

	it('global search skips resources the user may not view and answers table columns only', async () => {
		reset();
		let body = await (await post(`${api}/global-search`, { query: 'Alice' })).json();
		expect(body.members.results).toHaveLength(1);
		expect(body.members.results[0].record.password).toBeUndefined();
		expect(JSON.stringify(body)).not.toContain('$2b$10$hash');

		rules.canViewMembers = false;
		body = await (await post(`${api}/global-search`, { query: 'Alice' })).json();
		expect(body.members).toBeUndefined();

		reset();
		rules.hiddenTeamName = 'Secret';
		body = await (await post(`${api}/global-search`, { query: 'Secret' })).json();
		expect(body.teams).toBeUndefined();
	});

	it('export runs as a real export action of the table, never one the client names', async () => {
		reset();
		// 'edit' is allowed, but it is not an export action of this table
		const asEdit = await post(`${api}/members/export`, { format: 'csv', action: 'edit' });
		expect(asEdit.status).toBe(403);
		expect((await post(`${api}/members/export`, { format: 'csv', action: 'exportCsv' })).status).toBe(403);
		allowedActions.add('exportCsv');
		const ok = await post(`${api}/members/export`, { format: 'csv', action: 'exportCsv' });
		expect(ok.status).toBe(200);
		allowedActions.delete('exportCsv');
	});
});

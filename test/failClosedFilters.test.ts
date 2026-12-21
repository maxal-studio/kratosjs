import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	BaseResource,
	DateFilter,
	FormBuilder,
	SelectFilter,
	TableBuilder,
	TextColumn,
	TextInput,
	type HookContext,
	type ResourceHooks,
} from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #40: a scope a hook puts into the list filters must never vanish. The client's
 * empty values are removed before any hook runs; after the hooks the adapter applies every
 * value it is given (an empty list matches nothing) or refuses the query.
 */
const Note = new EntitySchema<any>({
	name: 'Note',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		owner: { type: 'string' },
		tag: { type: 'string', nullable: true },
		createdAt: { type: 'Date', nullable: true },
	} as any,
});

const state = {
	/** The beforeList hook for the test, if any. */
	beforeList: undefined as ((ctx: HookContext) => void) | undefined,
	/** What the hook saw in `params.filters`. */
	seen: undefined as Record<string, any> | undefined,
};

class NoteResource extends BaseResource {
	static slug = 'notes';
	static entity = Note;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title'), TextInput.make('owner')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title'), TextColumn.make('owner')])
			.filters([
				SelectFilter.make('owner').options({ ann: 'Ann', bob: 'Bob', cid: 'Cid' }).multiple(),
				SelectFilter.make('tag').options({ x: 'X' }),
				DateFilter.make('createdAt'),
			]);
	}
	static hooks(): ResourceHooks {
		return {
			beforeList: [
				ctx => {
					state.seen = ctx.input.params?.filters ? { ...ctx.input.params.filters } : undefined;
					state.beforeList?.(ctx);
				},
			],
		};
	}
}

let app: SqlitePanel;

beforeAll(async () => {
	app = await startSqlitePanel([Note], [NoteResource]);
	const em = app.panel.getEm().fork();
	em.create(Note, { title: 'A1', owner: 'ann', tag: 'x', createdAt: new Date('2024-01-10T12:00:00Z') });
	em.create(Note, { title: 'A2', owner: 'ann', tag: null, createdAt: new Date('2024-02-10T12:00:00Z') });
	em.create(Note, { title: 'B1', owner: 'bob', tag: 'x', createdAt: new Date('2024-03-10T12:00:00Z') });
	await em.flush();
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	state.beforeList = undefined;
	state.seen = undefined;
});

const titles = async (res: Response) => {
	expect(res.status).toBe(200);
	const body = await res.json();
	return (body.data as any[]).map(r => r.title).sort();
};

describe('a scope set by a hook', () => {
	it('an empty list set by a hook lists nothing', async () => {
		state.beforeList = ctx => {
			ctx.input.params!.filters = { ...ctx.input.params!.filters, owner: [] };
		};
		expect(await titles(await app.post('/notes/list'))).toEqual([]);
	});

	it('`filters.owner ??= ids` still scopes when the client sent an empty list', async () => {
		state.beforeList = ctx => {
			ctx.input.params!.filters ??= {};
			ctx.input.params!.filters.owner ??= ['bob'];
		};
		const res = await app.post('/notes/list', { filters: { owner: [] } });
		expect(state.seen?.owner).toBeUndefined(); // the client's empty list never reached the hook
		expect(await titles(res)).toEqual(['B1']);
	});

	it('a hook that pushes into the client list in place keeps the client value and its own', async () => {
		state.beforeList = ctx => {
			const filters = ctx.input.params!.filters!;
			(filters.owner as string[]).push('cid');
		};
		expect(await titles(await app.post('/notes/list', { filters: { owner: ['ann'] } }))).toEqual(['A1', 'A2']);
	});

	it('null set by a hook means IS NULL', async () => {
		state.beforeList = ctx => {
			ctx.input.params!.filters = { tag: null };
		};
		expect(await titles(await app.post('/notes/list'))).toEqual(['A2']);
	});

	it('an empty string set by a hook is an equality, not "no filter"', async () => {
		state.beforeList = ctx => {
			ctx.input.params!.filters = { owner: '' };
		};
		expect(await titles(await app.post('/notes/list'))).toEqual([]);
	});

	it('a range with neither end set by a hook refuses the list (500)', async () => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
		state.beforeList = ctx => {
			ctx.input.params!.filters = { createdAt: { from: '', to: null } };
		};
		const res = await app.post('/notes/list');
		spy.mockRestore();
		expect(res.status).toBe(500);
	});

	it('a relation filter that cannot be resolved refuses the list (500), not a wider list', async () => {
		const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		state.beforeList = ctx => {
			ctx.input.params!.filters = { 'account->owner': 'ann' };
		};
		const res = await app.post('/notes/list');
		spy.mockRestore();
		warn.mockRestore();
		expect(res.status).toBe(500);
		const body = await res.json();
		expect(JSON.stringify(body)).not.toContain('A1');
	});
});

describe("the client's empty values are removed before the hooks", () => {
	it('empty strings, empty lists and empty range ends do not reach the hooks', async () => {
		await app.post('/notes/list', {
			filters: { owner: [], tag: '', createdAt: { from: '', to: '2024-02-28' } },
		});
		expect(state.seen).toEqual({ createdAt: { to: '2024-02-28' } });
	});

	it('a range with both ends empty is removed', async () => {
		const res = await app.post('/notes/list', { filters: { createdAt: { from: '', to: null } } });
		expect(state.seen).toBeUndefined();
		expect(await titles(res)).toEqual(['A1', 'A2', 'B1']);
	});

	it('an empty multi-select from the client is "no filter"', async () => {
		expect(await titles(await app.post('/notes/list', { filters: { owner: [] } }))).toEqual(['A1', 'A2', 'B1']);
	});
});

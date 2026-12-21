import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	Action,
	BaseResource,
	FormBuilder,
	Panel,
	SelectFilter,
	SelectInput,
	TableBuilder,
	TextColumn,
	TextInput,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * Gamnoid #43: `SelectFilter.options()` took a fixed record, so a filter "which of my open
 * lookups" could not query. Select filters, and selects in action forms, now take
 * `async ({ user, em }) => options`, resolved per request in the schema endpoints; an
 * action's form data is validated against the options resolved for that request.
 */
const Lookup = new EntitySchema<any>({
	name: 'Lookup',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		owner: { type: 'string' },
	} as any,
});

const calls: any[] = [];

/** The open lookups of the signed-in admin, from the database */
const myLookups = async ({ user, em }: { user?: any; em?: any }) => {
	calls.push({ user: user?.id, hasEm: !!em });
	const rows = await em.find(Lookup, { owner: user?.id });
	return Object.fromEntries(rows.map((row: any) => [String(row.id), row.title]));
};

class LookupResource extends BaseResource {
	static slug = 'lookups';
	static entity = Lookup;
	static form() {
		return FormBuilder.make().schema([TextInput.make('title')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('title'), TextColumn.make('owner')])
			.filters([SelectFilter.make('id').label('My lookups').options(myLookups)])
			.headerActions([
				Action.make('claim').form(
					FormBuilder.make().schema([SelectInput.make('lookup').options(myLookups).required()]),
				),
			]);
	}
	static actions() {
		return {
			claim: async ({ formData }: any) => ({ success: true, message: `claimed ${formData.lookup}` }),
		};
	}
}

let adapter: InMemoryHttpAdapter;
let api: string;
let annFirst: number;
let bobFirst: number;

const send = (path: string, user: string, body?: unknown) =>
	fetch(`${api}${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { 'Content-Type': 'application/json', 'x-test-user': user },
		body: body === undefined ? undefined : JSON.stringify(body),
	});

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	const panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Lookup], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([LookupResource] as any);
	panel.use(async (req, _reply, next) => {
		const id = req.headers['x-test-user'];
		if (typeof id === 'string') (req as any).authUser = { id };
		await next();
	});
	await panel.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const em = panel.getEm().fork();
	const a = em.create(Lookup, { title: 'Ann 1', owner: 'ann' });
	em.create(Lookup, { title: 'Ann 2', owner: 'ann' });
	const b = em.create(Lookup, { title: 'Bob 1', owner: 'bob' });
	await em.flush();
	annFirst = a.id;
	bobFirst = b.id;
});

afterAll(async () => {
	await adapter.close();
});

beforeEach(() => {
	calls.length = 0;
});

describe('async per-request select options (Gamnoid #43)', () => {
	it('a select filter gets the options of the signed-in user', async () => {
		const ann = await (await send('/lookups/schema/table', 'ann')).json();
		const filter = ann.schema.filters.find((f: any) => f.name === 'id');
		expect(Object.values(filter.options)).toEqual(['Ann 1', 'Ann 2']);

		const bob = await (await send('/lookups/schema/table', 'bob')).json();
		expect(Object.values(bob.schema.filters[0].options)).toEqual(['Bob 1']);
		expect(calls.every(call => call.hasEm)).toBe(true);
	});

	it('a select in an action form gets its options per request', async () => {
		const ann = await (await send('/lookups/schema/table', 'ann')).json();
		const field = ann.schema.headerActions[0].form.components[0];
		expect(Object.values(field.options)).toEqual(['Ann 1', 'Ann 2']);
	});

	it("the action's form data is validated against the options resolved for the request", async () => {
		const ok = await send('/lookups/actions', 'ann', {
			action: 'claim',
			data: { formData: { lookup: String(annFirst) } },
		});
		expect(ok.status).toBe(200);

		// Bob's lookup is not one of Ann's options
		const refused = await send('/lookups/actions', 'ann', {
			action: 'claim',
			data: { formData: { lookup: String(bobFirst) } },
		});
		expect(refused.status).toBe(400);
	});

	// An async function compiled to ES2016 or older (Babel, tsc with an old target) is a plain
	// function returning a promise; its destructuring runs when it is called without arguments
	const compiledAsync = function (context: any) {
		const { user } = context;
		return Promise.resolve({ [`${user.id}-1`]: `${user.id} one` });
	};

	it('a select filter takes a function that is not an AsyncFunction (compiled async, sync)', async () => {
		const promised = SelectFilter.make('a').options(compiledAsync as any);
		expect(promised.toJSON()).toMatchObject({ options: {}, asyncOptions: true });
		expect(await promised.resolveOptions({ user: { id: 'ann' } as any })).toEqual({ 'ann-1': 'ann one' });

		const plain = SelectFilter.make('b').options((({ user }: any) => ({ [user.id]: 'Me' })) as any);
		expect(plain.toJSON()).toMatchObject({ options: {}, asyncOptions: true });
		expect(await plain.resolveOptions({ user: { id: 'bob' } as any })).toEqual({ bob: 'Me' });
	});

	it('a select input takes a compiled async function and a function returning a promise', async () => {
		const compiled = SelectInput.make('lookup').options(compiledAsync as any);
		expect(compiled.toJSON()).toMatchObject({ asyncOptions: true });
		expect((compiled.toJSON() as any).options).toBeUndefined();
		expect(await compiled.resolveOptions({ user: { id: 'ann' } as any })).toEqual({ 'ann-1': 'ann one' });

		const promised = SelectInput.make('other').options((() => Promise.resolve({ x: 'X' })) as any);
		expect(promised.toJSON()).toMatchObject({ asyncOptions: true });
		expect(await promised.resolveOptions({})).toEqual({ x: 'X' });

		// A plain function returning options is still evaluated when the form is built
		expect(
			SelectInput.make('fixed')
				.options(() => ({ y: 'Y' }))
				.toJSON(),
		).toMatchObject({ options: { y: 'Y' } });
		// One that throws without declaring a parameter still throws
		expect(() =>
			SelectInput.make('broken')
				.options(() => {
					throw new Error('boom');
				})
				.toJSON(),
		).toThrow('boom');
	});

	it('static options still work as before', () => {
		const json = SelectFilter.make('status').options({ open: 'Open' }).toJSON();
		expect(json.options).toEqual({ open: 'Open' });
	});
});

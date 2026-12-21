import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	BaseResource,
	FormBlock,
	FormBuilder,
	Page,
	Panel,
	StatsWidget,
	TableBlock,
	TableBuilder,
	TabsBlock,
	TextColumn,
	TextInput,
	WidgetBlock,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * Gamnoid #5: no core route handled a FormBlock's submit, nothing validated it, and it was
 * undocumented. `FormBlock.make(form).name('lookup').onSubmit(async ({ data, user, em }) =>
 * ({ message?, redirect?, blocks? }))` now gets `POST <api>/pages/:page/blocks/:block/submit`:
 * auth like every panel route, the page's access check, the block must survive
 * `pageBlocksFilter`, the data is validated with the block's form, and the returned blocks
 * are serialized for the client to render (a resource TableBlock's row actions run on the
 * resource's own endpoints).
 */
const Account = new EntitySchema<any>({
	name: 'Account',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		email: { type: 'string' },
	} as any,
});

class AccountResource extends BaseResource {
	static slug = 'accounts';
	static entity = Account;
	static form() {
		return FormBuilder.make().schema([TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('email')]);
	}
	static widgets() {
		return [StatsWidget.make('accounts_total').render(async (em, entity) => em.count(entity, {}))];
	}
}

const submissions: any[] = [];

const lookupForm = () =>
	FormBlock.make(FormBuilder.make().schema([TextInput.make('email').required(), TextInput.make('ticket')]))
		.name('lookup')
		.onSubmit(async ({ data, user, em }) => {
			submissions.push({ data, user: user?.id, hasEm: !!em });
			const found = await em!.find(Account, { email: data.email });
			if (found.length === 0) return { message: 'No account' };
			return {
				message: 'Found',
				blocks: [
					TableBlock.forResource('accounts').recordIds(found.map((a: any) => a.id)),
					WidgetBlock.make(StatsWidget.make('accounts_total')),
				],
			};
		});

class Support extends Page {
	static slug = 'support';
	static label = 'Support';
	static async blocks() {
		return [
			lookupForm(),
			FormBlock.make(FormBuilder.make().schema([TextInput.make('note')])).name('plain'),
			TabsBlock.make().tab('More', [
				FormBlock.make(FormBuilder.make().schema([TextInput.make('x')]))
					.name('nested')
					.onSubmit(async () => ({ redirect: '/admin/accounts' })),
				FormBlock.make(FormBuilder.make().schema([TextInput.make('y')]))
					.name('silent')
					.onSubmit(async () => undefined),
			]),
		];
	}
}

const gates = { page: true, dropLookup: false };

let adapter: InMemoryHttpAdapter;
let api: string;

const submit = async (block: string, body: unknown, page = 'support') => {
	const res = await fetch(`${api}/pages/${page}/blocks/${block}/submit`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', 'x-test-user': 'ann' },
		body: JSON.stringify(body),
	});
	return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	const panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Account], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([AccountResource] as any)
		.pages([Support]);
	panel.use(async (req, _reply, next) => {
		const id = req.headers['x-test-user'];
		if (typeof id === 'string') (req as any).authUser = { id };
		await next();
	});
	panel.registerPageAccessCheckHook(() => gates.page);
	panel.registerPageBlocksFilterHook(blocks =>
		gates.dropLookup ? blocks.filter((b: any) => b.name !== 'lookup') : blocks,
	);
	await panel.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
	const em = panel.getEm().fork();
	em.create(Account, { email: 'a@example.com' });
	await em.flush();
});

afterAll(async () => {
	await adapter.close();
});

beforeEach(() => {
	submissions.length = 0;
	gates.page = true;
	gates.dropLookup = false;
});

describe('FormBlock.onSubmit (Gamnoid #5)', () => {
	it('the page answer points the form at its submit route', async () => {
		const res = await fetch(`${api}/pages/support`);
		const body = await res.json();
		const [lookup, plain, tabs] = body.page.blocks;
		expect(lookup.name).toBe('lookup');
		expect(lookup.submitUrl).toBe('pages/support/blocks/lookup/submit');
		// A form block without onSubmit keeps its own submit URL (none here)
		expect(plain.submitUrl).toBeUndefined();
		expect(tabs.tabs[0].blocks[0].submitUrl).toBe('pages/support/blocks/nested/submit');
	});

	it('runs the handler with the validated data, the user and the entity manager', async () => {
		const { status, body } = await submit('lookup', { email: 'a@example.com', ticket: 'T-1', extra: 'dropped' });
		expect(status).toBe(200);
		expect(body.message).toBe('Found');
		expect(submissions).toEqual([{ data: { email: 'a@example.com', ticket: 'T-1' }, user: 'ann', hasEm: true }]);
	});

	it('answers the returned blocks serialized, with their widget data', async () => {
		const { body } = await submit('lookup', { email: 'a@example.com' });
		expect(body.blocks[0]).toMatchObject({ type: 'table', resource: 'accounts', recordIds: [1] });
		expect(body.blocks[1].type).toBe('widget');
		expect(body.widgetData).toEqual({ accounts_total: 1 });
	});

	it('validates the data with the block form', async () => {
		const { status, body } = await submit('lookup', { ticket: 'T-1' });
		expect(status).toBe(400);
		expect(body.field).toBe('email');
		expect(submissions).toEqual([]);
	});

	it('finds forms inside tabs and passes redirects through', async () => {
		const { status, body } = await submit('nested', { x: '1' });
		expect(status).toBe(200);
		expect(body.redirect).toBe('/admin/accounts');
	});

	it('a handler that returns nothing answers a success', async () => {
		const { status } = await submit('silent', { y: '1' });
		expect(status).toBe(200);
	});

	it('refuses when the page access check refuses', async () => {
		gates.page = false;
		const { status } = await submit('lookup', { email: 'a@example.com' });
		expect(status).toBe(403);
		expect(submissions).toEqual([]);
	});

	it('refuses a block the pageBlocksFilter removed', async () => {
		gates.dropLookup = true;
		const { status } = await submit('lookup', { email: 'a@example.com' });
		expect(status).toBe(404);
		expect(submissions).toEqual([]);
	});

	it('answers 404 for an unknown page, an unknown block, or a block without onSubmit', async () => {
		expect((await submit('lookup', {}, 'missing')).status).toBe(404);
		expect((await submit('nope', {})).status).toBe(404);
		expect((await submit('plain', { note: 'x' })).status).toBe(404);
	});
});

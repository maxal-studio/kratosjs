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
import { AuthProvider } from '../src/auth/AuthProvider';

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
		return [
			StatsWidget.make('accounts_total').render(async (em, entity) => {
				widgetRuns.count++;
				return em.count(entity, {});
			}),
		];
	}
}

const widgetRuns = { count: 0 };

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

/** One widget shown in three blocks (one in a tab): it runs once per page answer. */
class Stats extends Page {
	static slug = 'stats';
	static label = 'Stats';
	static async blocks() {
		return [
			WidgetBlock.make(StatsWidget.make('accounts_total')),
			WidgetBlock.make(StatsWidget.make('accounts_total')),
			TabsBlock.make().tab('More', [WidgetBlock.make(StatsWidget.make('accounts_total'))]),
		];
	}
}

/** Two submit-handling form blocks of one name: refused (the route finds blocks by name). */
class Dupes extends Page {
	static slug = 'dupes';
	static label = 'Dupes';
	static async blocks() {
		const form = () => FormBuilder.make().schema([TextInput.make('z')]);
		return [
			FormBlock.make(form())
				.name('same')
				.onSubmit(async () => ({ message: 'first' })),
			TabsBlock.make().tab('T', [
				FormBlock.make(form())
					.name('same')
					.onSubmit(async () => ({ message: 'second' })),
			]),
		];
	}
}

const gates = { page: true, dropLookup: false, dropWidgets: false, dropTabs: false };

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
		.pages([Support, Stats, Dupes]);
	panel.use(async (req, _reply, next) => {
		const id = req.headers['x-test-user'];
		if (typeof id === 'string') (req as any).authUser = { id };
		await next();
	});
	panel.registerPageAccessCheckHook(() => gates.page);
	panel.registerPageBlocksFilterHook(blocks =>
		blocks.filter(
			(b: any) =>
				!(gates.dropLookup && b.name === 'lookup') &&
				!(gates.dropWidgets && b.type === 'widget') &&
				!(gates.dropTabs && b.type === 'tabs'),
		),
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
	gates.dropWidgets = false;
	gates.dropTabs = false;
	widgetRuns.count = 0;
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

	it('the returned blocks go through pageBlocksFilter like the page answer', async () => {
		gates.dropWidgets = true;
		const { status, body } = await submit('lookup', { email: 'a@example.com' });
		expect(status).toBe(200);
		expect(body.blocks.map((b: any) => b.type)).toEqual(['table']);
		// A filtered widget does not run and sends no data
		expect(body.widgetData).toBeUndefined();
		expect(widgetRuns.count).toBe(0);
	});

	it('refuses a block inside a tabs block the pageBlocksFilter removed', async () => {
		gates.dropTabs = true;
		expect((await submit('nested', { x: '1' })).status).toBe(404);
	});

	it('refuses two submit-handling form blocks of one name on a page', async () => {
		expect((await fetch(`${api}/pages/dupes`)).status).toBe(500);
		expect((await submit('same', { z: '1' }, 'dupes')).status).toBe(500);
	});

	it('answers 404 for an unknown page, an unknown block, or a block without onSubmit', async () => {
		expect((await submit('lookup', {}, 'missing')).status).toBe(404);
		expect((await submit('nope', {})).status).toBe(404);
		expect((await submit('plain', { note: 'x' })).status).toBe(404);
	});
});

describe('page widgets (Gamnoid #10)', () => {
	it('a widget shown in several blocks runs once per page answer', async () => {
		const body = await (await fetch(`${api}/pages/stats`)).json();
		expect(body.widgetData).toEqual({ accounts_total: 1 });
		expect(widgetRuns.count).toBe(1);
	});
});

describe('the submit route requires auth and refuses cross-site cookie writes', () => {
	const staff = { id: 'staff-1', email: 'staff@example.com' };
	class StaffProvider extends AuthProvider {
		constructor() {
			super({ name: 'test', label: 'Test' });
		}
		async authenticate(credentials: any): Promise<any> {
			return credentials?.password === 'secret' ? { ...staff } : null;
		}
	}

	let authed: InMemoryHttpAdapter;
	let url: string;
	let cookie: string;

	beforeAll(async () => {
		authed = new InMemoryHttpAdapter();
		const panel = Panel.make('admin')
			.httpAdapter(authed)
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [Account], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.resources([AccountResource] as any)
			.pages([Support])
			.auth({
				jwt: { secret: 'a-test-secret-of-enough-length' },
				providers: [new StaffProvider()],
				getUserById: async id => (id === staff.id ? staff : null),
			});
		await panel.start(0);
		const base = `http://127.0.0.1:${authed.getPort()}/kratosjs/api`;
		url = `${base}/pages/support/blocks/nested/submit`;
		const login = await fetch(`${base}/auth/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ provider: 'test', email: staff.email, password: 'secret' }),
		});
		expect(login.status).toBe(200);
		cookie = login.headers
			.getSetCookie()
			.find(c => c.startsWith('kratosjs_access_token='))!
			.split(';')[0];
	});

	afterAll(async () => {
		await authed.close();
	});

	const post = (headers: Record<string, string>) =>
		fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{"x":"1"}' });

	it('answers 401 without a session', async () => {
		expect((await post({})).status).toBe(401);
	});

	it('runs for a same-origin request with the session cookie', async () => {
		expect((await post({ Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200);
	});

	it('refuses the session cookie on a cross-site request (403)', async () => {
		const res = await post({ Cookie: cookie, 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' });
		expect(res.status).toBe(403);
	});
});

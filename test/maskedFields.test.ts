import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SqliteDriver } from '@mikro-orm/sqlite';
import {
	Action,
	BaseResource,
	BulkAction,
	CustomFilter,
	FileUpload,
	FormBuilder,
	mask,
	Repeater,
	Section,
	SelectFilter,
	SelectInput,
	sessionGuard,
	TableBuilder,
	TextColumn,
	TextInput,
	tokenGuard,
	type MaskedFields,
	type Panel,
	type RevealEvent,
	ValidationError,
} from '../src';
import { createTestClient, InMemoryHttpAdapter, MemoryAuthStore, memoryUsers } from '../src/http/testing';
import { Panel as PanelClass } from '../src';
import { DataAdapter } from '../src/adapters/database/DataAdapter';
import { MASK } from '../src/resource/mask';
import { ALICE, BOB, SECRET } from './authPanel';
import { startSqlitePanel } from './sqlitePanel';

const Customer = new EntitySchema<any>({
	name: 'Customer',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
		email: { type: 'string', nullable: true },
		iban: { type: 'string', nullable: true },
		phone: { type: 'string', nullable: true, serializedName: 'tel' },
		meta: { type: 'json', nullable: true },
		note: { type: 'string', nullable: true },
	} as any,
});
const Order = new EntitySchema<any>({
	name: 'Order',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		customer: { kind: 'm:1', entity: () => 'Customer', nullable: true },
	} as any,
});

const EMAIL = 'jane.doe@example.com';
const MASKED = `j${MASK}@example.com`;
const PHONE = '+355691234567';
const IBAN = 'AL35202111090000000001234567';

const reveals: RevealEvent[] = [];
const state = { failAudit: false, denied: new Set<string>(), hide: '' };

class CustomerResource extends BaseResource {
	static slug = 'customers';
	static entity = Customer;
	static globallySearchableAttributes = ['name', 'email'];
	static maskedFields: MaskedFields = {
		email: mask.email({ reveal: { ttl: '45s', limit: { max: 5, windowSeconds: 600 } } }),
		iban: mask.last(4),
		phone: mask.all(),
	};
	static recordTitleAttribute = (record: any) => `${record.name} <${record.email}>`;
	static form() {
		return FormBuilder.make().schema([
			TextInput.make('name').required(),
			Section.make('Contact').schema([TextInput.make('email').email().required()]),
			TextInput.make('iban'),
			TextInput.make('note'),
		]);
	}
	static table() {
		return TableBuilder.make()
			.columns([
				TextColumn.make('name').searchable().sortable(),
				TextColumn.make('email').formatStateUsing((value: any) => `formatted ${value}`),
				TextColumn.make('iban'),
				TextColumn.make('label').formatStateUsing((_v: any, record: any) => `${record.name}/${record.email}`),
			])
			.actions([Action.make('mail').form(FormBuilder.make().schema([TextInput.make('email')]))]);
	}
	static actions() {
		return { mail: async ({ formData }: any) => ({ success: true, data: { sent: formData.email ?? null } }) };
	}
	static hooks() {
		return {
			onReveal: [
				(event: RevealEvent) => {
					if (state.failAudit) throw new Error('audit store is down');
					reveals.push(event);
				},
			],
		};
	}
}

class OrderResource extends BaseResource {
	static slug = 'orders';
	static entity = Order;
	static globallySearchableAttributes = ['title'];
	static recordTitleAttribute = (record: any) => `${record.title}: ${record.customer?.email}`;
	static relations() {
		return [{ name: 'people', resource: CustomerResource, localKey: 'id', foreignKey: 'note' }] as any;
	}
	static form() {
		return FormBuilder.make().schema([TextInput.make('title'), TextInput.make('customer')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([
				TextColumn.make('title').searchable(),
				TextColumn.make('customer.email'),
				TextColumn.make('who').formatStateUsing((_v: any, r: any) => String(r.customer?.email)),
			])
			.populate([{ path: 'customer' }])
			.extraFields(['customer']);
	}
}

/** The same entity, for people who work with the addresses: opts out for its own rows. */
class SupportResource extends BaseResource {
	static slug = 'support';
	static entity = Customer;
	static maskedFields: MaskedFields = { email: false };
	static form() {
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('email').searchable().sortable(), TextColumn.make('iban')]);
	}
}

/** Its reveal asks for a recent sign-in. */
class StrictResource extends BaseResource {
	static slug = 'strict';
	static entity = Customer;
	static maskedFields: MaskedFields = { email: mask.email({ reveal: { freshAuth: { within: '5m' } } }) };
	static form() {
		return FormBuilder.make().schema([TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static hooks() {
		return { onReveal: [(event: RevealEvent) => void reveals.push(event)] };
	}
}

/** Its reveal asks for a ticket number and a reason. */
class TicketResource extends BaseResource {
	static slug = 'tickets';
	static entity = Customer;
	static maskedFields: MaskedFields = {
		email: mask.email({
			reveal: {
				limit: { max: 2, windowSeconds: 600 },
				form: () =>
					FormBuilder.make().schema([
						TextInput.make('ticket')
							.required()
							.regex(/^T-\d+$/),
						SelectInput.make('reason').options(async ({ user }) => ({
							[`${user!.email}`]: 'Mine',
							call: 'A call',
						})),
					]),
			},
		}),
	};
	static form() {
		return FormBuilder.make().schema([TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('email')]);
	}
	static hooks() {
		return {
			onReveal: [
				(event: RevealEvent) => {
					if (event.formData.ticket === 'T-404') {
						throw new ValidationError({ message: 'No such ticket', field: 'ticket', rule: 'exists' });
					}
					reveals.push(event);
				},
			],
		};
	}
}

async function start(configure?: (panel: Panel) => void) {
	const panel = PanelClass.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.orm(
			{
				driver: SqliteDriver,
				dbName: ':memory:',
				entities: [Customer, Order],
				allowGlobalContext: true,
			},
			{ migrate: false, updateSchema: true },
		)
		.auth({
			secret: SECRET,
			users: { admins: memoryUsers([ALICE, BOB]) },
			guards: { admin: sessionGuard({ users: 'admins' }), api: tokenGuard({ users: 'admins' }) },
			store: new MemoryAuthStore(),
		})
		.resources([CustomerResource, OrderResource, SupportResource, StrictResource, TicketResource] as any);
	configure?.(panel);
	await panel.start(0);
	return panel;
}

describe('masked fields', () => {
	let panel: Panel;
	let client: ReturnType<typeof createTestClient>;
	let anna: any;

	beforeAll(async () => {
		panel = await start(p => {
			p.registerExporter('csv', rows => ({
				content: JSON.stringify(rows),
				contentType: 'text/csv',
				filename: 'x.csv',
			}));
			p.registerActionAccessCheckHook((action, slug) => !state.denied.has(`${slug}:${action}`));
			p.registerDataFilterHook(rows => rows.map(({ [state.hide]: _hidden, ...row }: any) => row));
		});
	});
	afterAll(() => panel.stop());

	beforeEach(async () => {
		reveals.length = 0;
		state.failAudit = false;
		state.denied.clear();
		state.hide = '';
		const em = panel.getOrm().em.fork();
		await em.nativeDelete('Order', {});
		await em.nativeDelete('Customer', {});
		anna = em.create('Customer', { name: 'Jane', email: EMAIL, iban: IBAN, phone: PHONE, note: 'Lamp' });
		em.create('Order', { title: 'Lamp', customer: anna });
		await em.flush();
		client = createTestClient(panel);
		await client.login({ email: ALICE.email, password: ALICE.password! });
	});

	/** Send a request and make sure no answer ever holds a masked value. */
	const send = async (method: 'get' | 'post', path: string, body?: unknown) => {
		const res = method === 'get' ? await client.get<any>(path) : await client.post<any>(path, body);
		const text = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
		for (const secret of [EMAIL, IBAN, PHONE, 'jane.doe']) expect(text).not.toContain(secret);
		return res;
	};
	const stored = async () => (await panel.getOrm().em.fork().find('Customer', {}))[0] as any;
	const reveal = (body: unknown, as = client) => as.post<any>('/customers/reveal', body);

	it('sends the mask in lists, computed columns, records and titles', async () => {
		const list = await send('post', '/customers/list', {});
		expect(list.body.data[0]).toMatchObject({
			name: 'Jane',
			email: MASKED, // its own formatter does not run
			iban: `${MASK}4567`,
			label: `Jane/${MASKED}`,
		});
		const view = await send('get', `/customers/${anna.id}`);
		expect(view.body.data).toMatchObject({ email: MASKED, iban: `${MASK}4567` });
		expect(view.body.metadata.recordTitle).toBe(`Jane <${MASKED}>`);
	});

	it("masks a related record in another resource's rows, titles and relation lists", async () => {
		const list = await send('post', '/orders/list', {});
		expect(list.body.data[0].customer.email).toBe(MASKED);
		expect(list.body.data[0].who).toBe(MASKED);
		const order = list.body.data[0];
		await send('get', `/orders/${order.__key ?? order.id}`);
		await panel
			.getOrm()
			.em.fork()
			.nativeUpdate('Customer', {}, { note: String(order.id) });
		const people = await send('post', `/orders/${order.__key ?? order.id}/relations/people/list`, {});
		expect(people.body.data[0].email).toBe(MASKED);
	});

	it('masks global search and exports', async () => {
		const found = await send('post', '/global-search', { query: 'Jane' });
		expect(JSON.stringify(found.body)).toContain(MASKED);
		// Not found by the value, nor a part of it
		for (const query of [EMAIL, 'jane.doe', 'doe@']) {
			const none = await client.post<any>('/global-search', { query });
			expect(JSON.stringify(none.body)).not.toContain('Jane');
		}
		const csv = await send('post', '/customers/export', { format: 'csv' });
		expect(csv.status).toBe(200);
		expect(String(csv.body)).toContain(MASKED);
	});

	it('answers a create and an update with the mask', async () => {
		const created = await client.post<any>('/customers', { name: 'New', email: 'new.person@example.com' });
		expect(created.status).toBe(201);
		expect(JSON.stringify(created.body)).not.toContain('new.person');
		expect(created.body.data.email).toBe(`n${MASK}@example.com`);
		const updated = await send('post', `/customers/update/${anna.id}`, { name: 'Janet' });
		expect(updated.body.data).toMatchObject({ name: 'Janet', email: MASKED });
		expect((await stored()).email).toBe(EMAIL);
	});

	it('never saves a mask over the value', async () => {
		// The form sends back what it was shown: nothing changes
		const same = await send('post', `/customers/update/${anna.id}`, { name: 'Janet', email: MASKED });
		expect(same.status).toBe(200);
		expect(await stored()).toMatchObject({ name: 'Janet', email: EMAIL });
		// Another mask, a mask in another field, a new record: refused
		for (const body of [{ email: `x${MASK}@example.com` }, { note: `write to ${MASKED}` }]) {
			const res = await send('post', `/customers/update/${anna.id}`, body);
			expect(res.status).toBe(400);
			expect(res.body).toMatchObject({ rule: 'masked' });
		}
		expect((await send('post', '/customers', { name: 'Copy', email: MASKED })).status).toBe(400);
		expect((await send('post', '/orders', { title: MASKED })).status).toBe(400);
		expect(await stored()).toMatchObject({ email: EMAIL, note: 'Lamp' });
		// A real new value is saved; dots that were stored already may stay
		await client.post(`/customers/update/${anna.id}`, { email: 'other@example.com' });
		expect((await stored()).email).toBe('other@example.com');
		const em = panel.getOrm().em.fork();
		await em.nativeUpdate('Customer', { id: anna.id }, { note: 'menu •• closed' });
		expect((await client.post(`/customers/update/${anna.id}`, { note: 'menu •• closed' })).status).toBe(200);
	});

	it('drops a prefilled mask from an action form', async () => {
		const res = await send('post', '/customers/actions', {
			action: 'mail',
			data: { recordIds: [String(anna.id)], formData: { email: MASKED } },
		});
		expect(res.status).toBe(200);
		expect(JSON.stringify(res.body)).toContain('"sent":null');
	});

	it('ignores a sort, filter or rule on a masked field, own or related', async () => {
		const em = panel.getOrm().em.fork();
		em.create('Customer', { name: 'Zoe', email: 'aaa@example.com' });
		await em.flush();
		const names = async (body: unknown, path = '/customers/list') =>
			(await client.post<any>(path, body)).body.data?.map((row: any) => row.name ?? row.title);
		const plain = await names({});
		expect(await names({ sort: 'email', sortDirection: 'asc' })).toEqual(plain);
		for (const [path, filter] of [
			['/customers/list', 'email'],
			['/orders/list', 'customer.email'],
		]) {
			const res = await client.post<any>(path, { filters: { [filter]: 'aaa@example.com' } });
			expect(res.status).toBe(400);
		}
		expect(await names({ sort: 'customer.email' }, '/orders/list')).toEqual(['Lamp']);
	});

	it('shows the value to a resource that opts out, for its own rows only', async () => {
		const list = await client.post<any>('/support/list', {});
		expect(list.body.data[0].email).toBe(EMAIL);
		expect(list.body.data[0].iban).toBe(`${MASK}4567`);
		// The opt-out cannot be revealed or used through the masked resource
		expect((await client.post('/support/reveal', { id: anna.id, field: 'email' })).status).toBe(403);
	});

	it('tells the page which fields are masked, and which this user may reveal', async () => {
		const table = await client.get<any>('/customers/schema/table');
		const column = (name: string) => table.body.schema.columns.find((c: any) => c.name === name);
		expect(column('email').masked).toEqual({ reveal: { ttl: 45 } });
		expect(column('iban').masked).toBe(true);
		expect(column('name').masked).toBeUndefined();
		const form = await client.get<any>('/customers/schema/form');
		expect(JSON.stringify(form.body.schema)).toContain('"masked":{"reveal":{"ttl":45}}');
		state.denied.add('customers:reveal:email');
		const denied = await client.get<any>('/customers/schema/table');
		expect(denied.body.schema.columns.find((c: any) => c.name === 'email').masked).toBe(true);
	});

	describe('reveal', () => {
		it('gives one value to a user who may see it, after the audit', async () => {
			const res = await reveal({ id: String(anna.id), field: 'email' });
			expect(res.status).toBe(200);
			expect(res.body).toEqual({ value: EMAIL, expiresIn: 45 });
			expect(res.headers.get('cache-control')).toBe('no-store');
			expect(reveals).toHaveLength(1);
			expect(reveals[0]).toMatchObject({ field: 'email', recordId: String(anna.id) });
			expect(reveals[0].user.email).toBe(ALICE.email);
			expect(reveals[0].record.email).toBe(EMAIL);
		});

		it('shows nothing when the audit fails', async () => {
			state.failAudit = true;
			const res = await reveal({ id: String(anna.id), field: 'email' });
			expect(res.status).toBe(500);
			expect(JSON.stringify(res.body)).not.toContain('jane');
		});

		it('refuses everything else', async () => {
			for (const field of ['iban', 'name', 'nope', '__proto__', 'constructor', 'customer.email', 7, undefined]) {
				expect((await reveal({ id: String(anna.id), field })).status).toBe(403);
			}
			expect((await reveal({ id: '99999', field: 'email' })).status).toBe(404);
			expect((await reveal({ id: { $ne: null }, field: 'email' })).status).toBe(404);
			state.denied.add('customers:reveal:email');
			expect((await reveal({ id: String(anna.id), field: 'email' })).status).toBe(403);
			state.denied.clear();
			state.hide = 'email';
			expect((await reveal({ id: String(anna.id), field: 'email' })).status).toBe(403);
			expect((await reveal({ id: String(anna.id), field: 'email' }, createTestClient(panel))).status).toBe(401);
			expect(reveals).toEqual([]);
		});

		it('asks for a recent sign-in when the mask wants one', async () => {
			const stale = createTestClient(panel);
			await stale.actingAs({ id: ALICE.id });
			const body = { id: String(anna.id), field: 'email' };
			const refused = await stale.post<any>('/strict/reveal', body);
			expect(refused.status).toBe(403);
			expect(refused.body.code).toBe('fresh_auth_required');
			expect(reveals).toEqual([]);
			await stale.post('/auth/confirm', { method: 'password', payload: { password: ALICE.password } });
			expect((await stale.post<any>('/strict/reveal', body)).body.value).toBe(EMAIL);
		});

		it('asks for what the form wants first, and gives it to the hook', async () => {
			const ask = (formData?: unknown) =>
				client.post<any>('/tickets/reveal', { id: anna.id, field: 'email', formData });
			// Nothing, or something else than the form takes: no value, no audit, no reveal counted
			for (const [formData, field] of [
				[undefined, 'ticket'],
				[null, 'ticket'],
				[[{ ticket: 'T-1' }], 'ticket'],
				[{ ticket: 'x' }, 'ticket'],
				[{ ticket: 'T-1', reason: 'other' }, 'reason'],
			] as const) {
				const res = await ask(formData);
				expect(res.status).toBe(400);
				expect(res.body.field).toBe(field);
				expect(JSON.stringify(res.body)).not.toContain(EMAIL);
			}
			expect(reveals).toEqual([]);

			// Options of this request; only the form's own fields reach the hook
			const res = await ask({ ticket: 'T-1', reason: ALICE.email, admin: true });
			expect(res.body).toEqual({ value: EMAIL, expiresIn: 60 });
			expect(reveals[0].formData).toEqual({ ticket: 'T-1', reason: ALICE.email });
			// The hook refuses with a message for a field
			const refused = await ask({ ticket: 'T-404' });
			expect(refused.status).toBe(400);
			expect(refused.body).toMatchObject({ field: 'ticket', message: 'No such ticket' });
			expect((await ask({ ticket: 'T-1' })).status).toBe(429);
			// Without a form there is nothing to give
			await reveal({ id: anna.id, field: 'email', formData: { ticket: 'T-1' } });
			expect(reveals[1].formData).toEqual({});
		});

		it('sends the form to a user who may reveal, only', async () => {
			for (const path of ['/tickets/schema/form', '/tickets/schema/table']) {
				const fieldOf = async () => {
					const { schema } = (await client.get<any>(path)).body;
					return (schema.columns ?? schema.components).find((c: any) => c.name === 'email');
				};
				const { form } = (await fieldOf()).masked.reveal;
				expect(form.components.map((c: any) => c.name)).toEqual(['ticket', 'reason']);
				expect(form.components[1].options).toEqual({ [ALICE.email]: 'Mine', call: 'A call' });
				state.denied.add('tickets:reveal:email');
				expect((await fieldOf()).masked).toBe(true);
				state.denied.clear();
			}
		});

		it('counts per user, and says when to come back', async () => {
			const bob = createTestClient(panel);
			await bob.login({ email: BOB.email, password: BOB.password! });
			const statuses: number[] = [];
			let last: any;
			for (let i = 0; i < 6; i++) {
				last = await reveal({ id: String(anna.id), field: 'email' }, bob);
				statuses.push(last.status);
			}
			expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
			expect(last.body.code).toBe('reveal_limit');
			expect(Number(last.headers.get('retry-after'))).toBeGreaterThan(500);
		});
	});

	it('masks a copy for what an app sends itself', async () => {
		const record = await stored();
		expect(mask.apply(CustomerResource as any, record)).toMatchObject({ name: 'Jane', email: MASKED });
		expect(mask.apply(CustomerResource as any, [record])[0].email).toBe(MASKED);
		expect(record.email).toBe(EMAIL);
		// Also under the name the ORM's serializer gives it
		expect(mask.apply(CustomerResource as any, { tel: PHONE })).toEqual({ tel: MASK });
	});
});

describe('masks', () => {
	it('hide the value and its length', () => {
		expect(mask.email().apply('ab@example.com')).toBe(`a${MASK}@example.com`);
		expect(mask.email().apply('a@example.com')).toBe(`${MASK}@example.com`);
		expect(mask.email().apply('not an address')).toBe(MASK);
		expect(mask.email().apply('jane@example.com, +355 69 123')).toBe(MASK);
		expect(mask.last(4).apply('12345')).toBe(MASK);
		expect(mask.last(4).apply('123456789012')).toBe(`${MASK}9012`);
		expect(mask.all().apply(12)).toBe(MASK);
		for (const empty of [null, undefined, '']) expect(mask.all().apply(empty)).toBe(empty);
	});

	it('a broken mask function shows nothing', () => {
		for (const fn of [
			(value: string) => value,
			(value: string) => `••${value}`,
			() => 'plain',
			() => undefined as never,
			() => {
				throw new Error('no');
			},
		]) {
			expect(mask.using(fn).apply('secret')).toBe(MASK);
		}
	});

	it('refuse options that make no sense', () => {
		expect(() => mask.last(0)).toThrow('1 to 8');
		expect(() => mask.email({ reveal: { ttl: '1h' } })).toThrow('ttl');
		expect(() => mask.email({ reveal: { limit: { max: 0, windowSeconds: 1 } } })).toThrow('limit');
		expect(() => mask.email({ search: 'contains' as never })).toThrow('exact');
	});
});

describe('the start check', () => {
	const refuses = async (overrides: Record<string, any>, message: RegExp | string) => {
		class Checked extends BaseResource {
			static slug = 'checked';
			static entity = Customer;
			static maskedFields: MaskedFields = overrides.maskedFields ?? { email: mask.email() };
			static form() {
				return FormBuilder.make().schema([TextInput.make('name')]);
			}
			static table() {
				return overrides.table?.() ?? TableBuilder.make().columns([TextColumn.make('name')]);
			}
		}
		const resources = [Checked, ...(overrides.resources ?? [])];
		await expect(startSqlitePanel([Customer, Order], resources)).rejects.toThrow(message);
	};

	it('refuses a mask that would not hold', async () => {
		await refuses({ maskedFields: { emial: mask.email() } }, 'not a property');
		await refuses({ maskedFields: { id: mask.all() } }, 'primary key');
		await refuses({ maskedFields: { meta: mask.all() } }, 'plain value');
		await refuses({ maskedFields: { email: 'x' } }, 'must be a mask');
		await refuses({ maskedFields: { email: mask.email({ reveal: true }) } }, 'onReveal');
		const table = (build: (t: TableBuilder) => TableBuilder) => () => build(TableBuilder.make());
		await refuses({ table: table(t => t.columns([TextColumn.make('email').sortable()])) }, 'sortable');
		await refuses({ table: table(t => t.columns([TextColumn.make('email').searchable()])) }, 'searchable');
		await refuses(
			{ table: table(t => t.columns([TextColumn.make('name')]).filters([SelectFilter.make('email')])) },
			'filter',
		);
		await refuses(
			{ table: table(t => t.columns([TextColumn.make('name')]).defaultSort('email', 'asc')) },
			'defaultSort',
		);
	});

	it('refuses a reveal form that asks for nothing, or for a file', async () => {
		const start = (form: any) => {
			class Asked extends CustomerResource {
				static maskedFields: MaskedFields = { email: mask.email({ reveal: { form } }) };
			}
			return startSqlitePanel([Customer, Order], [Asked]);
		};
		const cases: Array<[any, string]> = [
			[FormBuilder.make().schema([]), 'has no field'],
			[FormBuilder.make().schema([Section.make('A').schema([FileUpload.make('proof')])]), 'fileUpload'],
			[{ ticket: 'text' }, 'must be a FormBuilder'],
		];
		for (const [form, message] of cases) await expect(start(form)).rejects.toThrow(message);
	});

	it('refuses two different masks of one property', async () => {
		class Other extends BaseResource {
			static slug = 'other';
			static entity = Customer;
			static maskedFields: MaskedFields = { email: mask.all() };
			static form() {
				return FormBuilder.make().schema([TextInput.make('name')]);
			}
			static table() {
				return TableBuilder.make().columns([TextColumn.make('name')]);
			}
		}
		await refuses({ resources: [Other] }, 'different ways');
	});
});

describe('masks and other kinds of data', () => {
	const table = (...names: string[]) => TableBuilder.make().columns(names.map(name => TextColumn.make(name)));
	const form = () => FormBuilder.make().schema([TextInput.make('name')]);

	it('hold for the entities that extend the masked one, and the one it extends', async () => {
		const Person = new EntitySchema<any>({
			name: 'Person',
			discriminatorColumn: 'kind',
			discriminatorValue: 'person',
			properties: {
				id: { type: 'number', primary: true, autoincrement: true },
				kind: { type: 'string' },
				name: { type: 'string' },
				email: { type: 'string', nullable: true },
			} as any,
		});
		const Employee = new EntitySchema<any>({
			name: 'Employee',
			extends: 'Person',
			discriminatorValue: 'employee',
			properties: { salary: { type: 'number', nullable: true } } as any,
		});
		class PersonResource extends BaseResource {
			static slug = 'people';
			static entity = Person;
			static form = form;
			static table = () => table('name', 'email', 'salary');
		}
		class EmployeeResource extends PersonResource {
			static slug = 'employees';
			static entity = Employee;
			static maskedFields: MaskedFields = { email: mask.email(), salary: mask.all() };
		}
		const panel = await startSqlitePanel([Person, Employee], [PersonResource, EmployeeResource]);
		try {
			const em = panel.panel.getOrm().em.fork();
			em.create('Employee', { name: 'Jane', email: EMAIL, salary: 91234 });
			await em.flush();
			for (const slug of ['people', 'employees']) {
				const text = await (await panel.post(`/${slug}/list`)).text();
				expect(text).toContain(MASKED);
				expect(text).not.toContain('91234');
			}
		} finally {
			await panel.close();
		}
	});

	it('hold for a resource with its own data source', async () => {
		const row = { id: 1, name: 'Jane', email: EMAIL };
		class OwnAdapter extends DataAdapter {
			async create(data: any) {
				return data;
			}
			async findById() {
				return row;
			}
			async findByIds() {
				return [row];
			}
			async update(_id: any, data: any) {
				return { ...row, ...data };
			}
			async delete() {
				return { deleted: [] };
			}
			async list() {
				return { data: [row], pagination: { page: 1, limit: 10, total: 1, pages: 1 } } as any;
			}
			async buildFiltersQuery() {
				return {};
			}
			async listRelated() {
				return this.list();
			}
		}
		class OwnResource extends BaseResource {
			static slug = 'own';
			static dataAdapter = () => new OwnAdapter();
			static maskedFields: MaskedFields = { email: mask.email() };
			static form = () => FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
			static table = () => table('name', 'email');
		}
		const http = new InMemoryHttpAdapter();
		const panel = PanelClass.make('admin').httpAdapter(http).adminClient(false).resources([OwnResource]);
		await panel.start(0);
		try {
			const client = createTestClient(panel);
			for (const res of [await client.post<any>('/own/list', {}), await client.get<any>('/own/1')]) {
				expect(res.status).toBe(200);
				expect(JSON.stringify(res.body)).toContain(MASKED);
				expect(JSON.stringify(res.body)).not.toContain(EMAIL);
			}
		} finally {
			await http.close();
		}
	});

	it('refuse a table grouped by, or computing over, a masked field', async () => {
		for (const grouping of [
			(t: TableBuilder) => t.groupBy('email').metrics([{ name: 'n', type: 'count' } as any]),
			(t: TableBuilder) => t.groupBy('name').metrics([{ name: 'm', type: 'max', field: 'email' } as any]),
		]) {
			class Grouped extends BaseResource {
				static slug = 'grouped';
				static entity = Customer;
				static maskedFields: MaskedFields = { email: mask.email() };
				static form = form;
				static table = () => grouping(table('name'));
			}
			await expect(startSqlitePanel([Customer, Order], [Grouped])).rejects.toThrow('groups its table');
		}
	});
});

describe('masks and records of the ORM itself', () => {
	const SECRETS = { email: EMAIL, phone: PHONE, password: 'HASH-canary' };
	const Buyer = new EntitySchema<any>({
		name: 'Buyer',
		properties: {
			id: { type: 'number', primary: true, autoincrement: true },
			name: { type: 'string' },
			homeEmail: { type: 'string', nullable: true, fieldName: 'home_email' },
			phone: { type: 'string', nullable: true, serializedName: 'tel' },
			password: { type: 'string', nullable: true, hidden: true },
			note: { type: 'string', nullable: true },
			sales: { kind: '1:m', entity: () => 'Sale', mappedBy: 'buyer' },
		} as any,
	});
	const Sale = new EntitySchema<any>({
		name: 'Sale',
		properties: {
			id: { type: 'number', primary: true, autoincrement: true },
			title: { type: 'string' },
			buyer: { kind: 'm:1', entity: () => 'Buyer', nullable: true, eager: true },
		} as any,
	});
	const audited: RevealEvent[] = [];
	const names = (...columns: string[]) => TableBuilder.make().columns(columns.map(name => TextColumn.make(name)));
	class BuyerResource extends BaseResource {
		static slug = 'buyers';
		static entity = Buyer;
		static maskedFields: MaskedFields = {
			homeEmail: mask.email(),
			phone: mask.all({ reveal: { ttl: '60s' } }),
		};
		static form = () =>
			FormBuilder.make().schema([
				TextInput.make('name'),
				TextInput.make('homeEmail').email(),
				TextInput.make('tel'),
				TextInput.make('note').required((c: any) => !c.get('homeEmail')),
			]);
		static table = () =>
			names('name', 'homeEmail').actions([
				Action.make('mail').form(
					FormBuilder.make().schema([TextInput.make('homeEmail').email(), TextInput.make('text')]),
				),
			]);
		static actions = () => ({
			mail: async ({ formData }: any) => ({ success: true, data: { sent: formData } }),
		});
		static hooks = () => ({ onReveal: [(event: RevealEvent) => void audited.push(event)] });
	}
	class SaleResource extends BaseResource {
		static slug = 'sales';
		static entity = Sale;
		static form = () =>
			FormBuilder.make().schema([
				TextInput.make('title'),
				SelectInput.make('buyer').relationship('buyer', 'name', 'buyers'),
			]);
		static table = () => names('title').filters([CustomFilter.make('buyer'), CustomFilter.make('period')]);
		static hooks = () => ({
			afterFindById: [
				async (ctx: any) => {
					const row = ctx.output.data;
					const target = Array.isArray(row) ? row[0] : row;
					if (!target || !attach) return;
					const em = sqlite.panel.getOrm().em.fork();
					const buyer: any = await em.findOne('Buyer', { name: 'Jane' }, { populate: ['sales'] as never });
					target.buyer = buyer;
					target.watchers = [buyer];
					target.others = buyer.sales;
				},
			],
		});
	}
	let sqlite: Awaited<ReturnType<typeof startSqlitePanel>>;
	let client: ReturnType<typeof createTestClient>;
	let attach = false;
	let jane: any;
	let sale: any;

	beforeAll(async () => {
		const panel = PanelClass.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.orm(
				{ driver: SqliteDriver, dbName: ':memory:', entities: [Buyer, Sale], allowGlobalContext: true },
				{ migrate: false, updateSchema: true },
			)
			.auth({
				secret: SECRET,
				users: { admins: memoryUsers([ALICE]) },
				guards: { admin: sessionGuard({ users: 'admins' }) },
				store: new MemoryAuthStore(),
			})
			.resources([BuyerResource, SaleResource] as any);
		await panel.start(0);
		sqlite = { panel } as never;
		client = createTestClient(panel);
		await client.login({ email: ALICE.email, password: ALICE.password! });
	});
	afterAll(() => sqlite.panel.stop());
	beforeEach(async () => {
		attach = false;
		audited.length = 0;
		const em = sqlite.panel.getOrm().em.fork();
		await em.nativeDelete('Sale', {});
		await em.nativeDelete('Buyer', {});
		jane = em.create('Buyer', {
			name: 'Jane',
			homeEmail: EMAIL,
			phone: PHONE,
			password: SECRETS.password,
			note: 'x',
		});
		sale = em.create('Sale', { title: 'Lamp', buyer: jane });
		await em.flush();
	});
	const holdsNoSecret = (value: unknown) => {
		const text = JSON.stringify(value);
		for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
		return text;
	};
	const storedBuyer = () => sqlite.panel.getOrm().em.fork().findOneOrFail('Buyer', { id: jane.id }) as Promise<any>;

	it('an entity instance is masked without its hidden properties, at every depth', async () => {
		const em = sqlite.panel.getOrm().em.fork();
		const entity: any = await em.findOne('Buyer', { id: jane.id }, { populate: ['sales'] as never });
		const text = holdsNoSecret(mask.apply(BuyerResource as any, entity));
		expect(text).toContain(MASKED);
		expect(text).toContain('Lamp');
		const order: any = await em.findOne('Sale', { id: sale.id });
		expect(holdsNoSecret(mask.apply(SaleResource as any, order))).toContain(MASKED);
		// Under any name, in a list or a collection
		const attached = { id: 1, a: entity, b: [entity], c: entity.sales, d: [1, { x: 2 }] };
		const masked: any = mask.apply(SaleResource as any, attached);
		expect(holdsNoSecret(masked)).toContain(MASKED);
		expect(masked.d).toEqual([1, { x: 2 }]);
	});

	it('entities a hook attaches to a record are masked too', async () => {
		attach = true;
		const res = await client.get<any>(`/sales/${sale.id}`);
		expect(res.status).toBe(200);
		holdsNoSecret(res.body);
	});

	it('a custom filter named like a relation cannot reach the value', async () => {
		for (const value of [
			{ homeEmail: EMAIL },
			{ home_email: EMAIL },
			{ homeEmail: [EMAIL, 'a@b.c'] },
			{ sales: { buyer: { tel: PHONE } } },
		]) {
			const res = await client.post<any>('/sales/list', { filters: { buyer: value } });
			expect(res.status).toBe(400);
		}
		expect((await client.post('/sales/list', { filters: { buyer: { name: 'Jane' } } })).status).toBe(200);
	});

	it('a record that holds a masked related record can be saved', async () => {
		const opened = await client.get<any>(`/sales/${sale.id}`);
		expect(opened.body.data.buyer.homeEmail).toBe(MASKED);
		const res = await client.post<any>(`/sales/update/${sale.id}`, { ...opened.body.data, title: 'Chair' });
		expect(res.status).toBe(200);
		expect(await storedBuyer()).toMatchObject({ homeEmail: EMAIL, phone: PHONE });
		// Without a key it would be a new record that keeps the dots
		const refused = await client.post<any>(`/sales/update/${sale.id}`, { buyer: { homeEmail: MASKED } });
		expect(refused.status).toBe(400);
	});

	it('the audit holds the key of the record, however the client wrote the id', async () => {
		const id = String(jane.id);
		for (const sent of [id, ` ${id} `, `0${id}`]) {
			const res = await client.post<any>('/buyers/reveal', { id: sent, field: 'tel' });
			if (res.status === 200) expect(res.body.value).toBe(PHONE);
		}
		expect(audited.length).toBeGreaterThan(0);
		for (const event of audited) expect(event).toMatchObject({ field: 'phone', recordId: id });
	});

	it('rules that depend on a masked field read the stored value', async () => {
		const update = (body: unknown) => client.post<any>(`/buyers/update/${jane.id}`, body);
		// The note is required without an email: there is one, sent back as its mask or not at all
		expect((await update({ name: 'Jane', homeEmail: MASKED, note: '' })).status).toBe(200);
		expect((await update({ name: 'Jane', note: '' })).status).toBe(200);
		expect((await update({ name: 'Jane', homeEmail: '', note: '' })).status).toBe(400);
		expect((await storedBuyer()).homeEmail).toBe(EMAIL);
	});

	it('an unchanged mask in an action form is dropped before its rules run', async () => {
		const run = (formData: unknown) =>
			client.post<any>('/buyers/actions', { action: 'mail', data: { recordIds: [String(jane.id)], formData } });
		const res = await run({ homeEmail: MASKED, text: 'hi' });
		expect(res.status).toBe(200);
		expect(JSON.stringify(res.body)).toContain('"sent":{"text":"hi"}');
		expect((await run({ text: `to ${MASKED}` })).status).toBe(400);
	});

	it('the name of the column is refused like the name of the property', async () => {
		for (const build of [
			(t: TableBuilder) => t.groupBy('home_email').metrics([{ name: 'n', type: 'count' } as any]),
			(t: TableBuilder) => t.groupBy('name').metrics([{ name: 'm', type: 'max', field: 'home_email' } as any]),
			(t: TableBuilder) => t.filters([SelectFilter.make('home_email')]),
			(t: TableBuilder) => t.columns([TextColumn.make('name').searchable().searchUsing(['home_email'])]),
			(t: TableBuilder) => t.columns([TextColumn.make('home_email').sortable()]),
		]) {
			class Checked extends BaseResource {
				static slug = 'checked';
				static entity = Buyer;
				static maskedFields: MaskedFields = { homeEmail: mask.email() };
				static form = () => FormBuilder.make().schema([TextInput.make('name')]);
				static table = () => build(names('name'));
			}
			await expect(startSqlitePanel([Buyer, Sale], [Checked])).rejects.toThrow('masked');
		}
	});

	it('a Repeater that edits a masked field of related records is refused', async () => {
		class SellerResource extends BaseResource {
			static slug = 'sellers';
			static entity = Sale;
			static maskedFields: MaskedFields = { title: mask.all() };
			static form = () => FormBuilder.make().schema([TextInput.make('title')]);
			static table = () => names('id');
		}
		class Owner extends BaseResource {
			static slug = 'owners';
			static entity = Buyer;
			static form = () => FormBuilder.make().schema([Repeater.make('sales').schema([TextInput.make('title')])]);
			static table = () => names('name');
		}
		await expect(startSqlitePanel([Buyer, Sale], [SellerResource, Owner])).rejects.toThrow('Repeater "sales"');
	});
});

describe('a column hidden from the user', () => {
	it('is not searched, in the list and in a relation of another record', async () => {
		class People extends BaseResource {
			static slug = 'people';
			static entity = Customer;
			static form() {
				return FormBuilder.make().schema([TextInput.make('name')]);
			}
			static table() {
				return TableBuilder.make().columns([
					TextColumn.make('name').searchable(),
					TextColumn.make('iban').searchable(),
				]);
			}
		}
		class Orders extends BaseResource {
			static slug = 'orders';
			static entity = Order;
			static form() {
				return FormBuilder.make().schema([TextInput.make('title')]);
			}
			static table() {
				return TableBuilder.make().columns([TextColumn.make('title')]);
			}
			static relations() {
				return [{ name: 'people', resource: People, localKey: 'id', foreignKey: 'note' }] as any;
			}
		}
		let hidden = '';
		const panel = await startSqlitePanel([Customer, Order], [People, Orders], p =>
			p.registerTableSchemaFilterHook(
				(schema: any) => ({ ...schema, columns: schema.columns.filter((c: any) => c.name !== hidden) }) as any,
			),
		);
		try {
			const em = panel.panel.getOrm().em.fork();
			const order = em.create('Order', { title: 'Lamp' }) as any;
			await em.flush();
			em.create('Customer', { name: 'Jane', iban: IBAN, note: String(order.id) });
			await em.flush();
			const found = async (path: string) =>
				((await (await panel.post(path, { search: IBAN })).json()) as any).data.length;
			const paths = ['/people/list', `/orders/${order.id}/relations/people/list`];
			for (const path of paths) expect(await found(path)).toBe(1);
			hidden = 'iban';
			for (const path of paths) expect(await found(path)).toBe(0);
		} finally {
			await panel.close();
		}
	});
});

describe("search: 'exact'", () => {
	it('finds a record by its whole masked value only', async () => {
		class Exact extends BaseResource {
			static slug = 'exact';
			static entity = Customer;
			static maskedFields: MaskedFields = { email: mask.email({ search: 'exact' }) };
			static form() {
				return FormBuilder.make().schema([TextInput.make('name')]);
			}
			static table() {
				return TableBuilder.make().columns([TextColumn.make('name'), TextColumn.make('email').searchable()]);
			}
		}
		const panel = await startSqlitePanel([Customer, Order], [Exact]);
		try {
			await panel.post('/exact', { name: 'Jane' });
			const em = panel.panel.getOrm().em.fork();
			await em.nativeUpdate('Customer', {}, { email: EMAIL });
			const count = async (search: string) =>
				((await (await panel.post('/exact/list', { search })).json()) as any).data.length;
			expect(await count(EMAIL)).toBe(1);
			for (const part of ['jane', 'jane.doe', 'example.com', '%', EMAIL.slice(0, -1)]) {
				expect(await count(part)).toBe(0);
			}
			// Nothing is revealed on a panel without sign-in
			expect((await panel.post('/exact/reveal', { id: '1', field: 'email' })).status).toBe(403);
		} finally {
			await panel.close();
		}
	});
});

describe('a masked field the user is not shown', () => {
	const GUESSES = [MASKED, `x${MASK}@example.com`, `j${MASK}@other.com`];
	const handled: any[] = [];
	/** What the orders' beforeValidate hook got. */
	const seen: any[] = [];

	class People extends BaseResource {
		static slug = 'people';
		static entity = Customer;
		static maskedFields: MaskedFields = { email: mask.email(), iban: mask.last(4) };
		static form() {
			return FormBuilder.make().schema([
				TextInput.make('name'),
				TextInput.make('email'),
				TextInput.make('note').rules(['same:email']),
			]);
		}
		static table() {
			const form = () => FormBuilder.make().schema([TextInput.make('email'), TextInput.make('text')]);
			const assign = FormBuilder.make().schema([
				TextInput.make('iban'),
				SelectInput.make('assignee').relationship('assignee', 'name', 'people'),
				Repeater.make('people').schema([TextInput.make('name')]),
			]);
			return TableBuilder.make()
				.columns([TextColumn.make('name'), TextColumn.make('email')])
				.extraFields(['iban'])
				.actions([Action.make('mail').form(form()), Action.make('plain'), Action.make('assign').form(assign)])
				.bulkActions([BulkAction.make('mailAll').form(form())]);
		}
		static actions() {
			const run = async ({ formData }: any) => {
				handled.push(formData);
				return { success: true };
			};
			return { mail: run, plain: run, assign: run, mailAll: run };
		}
	}
	class Orders extends BaseResource {
		static slug = 'orders';
		static entity = Order;
		static form = () =>
			FormBuilder.make().schema([TextInput.make('title'), SelectInput.make('customer').disabled()]);
		static hooks() {
			return { beforeValidate: [(ctx: any) => void seen.push({ ...ctx.input.data[0] })] };
		}
		static table = () => TableBuilder.make().columns([TextColumn.make('title')]);
		static relations() {
			return [{ name: 'people', resource: People, localKey: 'title', foreignKey: 'note' }] as any;
		}
	}

	/** How the field is kept from the user: out of the form, locked in it, or out of the record. */
	const hide = { form: false, lock: false, record: '' as string | number, as: undefined as unknown, listed: false };
	let app: Awaited<ReturnType<typeof startSqlitePanel>>;
	let jane: any;
	let zoe: any;
	let order: any;

	beforeAll(async () => {
		app = await startSqlitePanel([Customer, Order], [People, Orders], p => {
			p.registerFormSchemaFilterHook(
				(schema: any) =>
					({
						...schema,
						components: schema.components
							.filter((c: any) => !hide.form || c.name !== 'email')
							.map((c: any) => (hide.lock && c.name === 'email' ? { ...c, readOnly: true } : c)),
					}) as any,
			);
			p.registerTableSchemaFilterHook(
				(schema: any) =>
					({
						...schema,
						columns: schema.columns.filter((c: any) => !(hide.form || hide.lock) || c.name !== 'email'),
					}) as any,
			);
			p.registerDataFilterHook((rows: any[], _slug: string, operation: string) =>
				rows.map(row => {
					if (hide.listed && operation === 'list') return row;
					if (hide.record !== 'all' && hide.record !== row.id) return row;
					const { email: _hidden, ...rest } = row;
					return hide.as === undefined ? rest : { ...rest, email: hide.as };
				}),
			);
		});
	});
	afterAll(() => app.close());
	beforeEach(async () => {
		handled.length = 0;
		Object.assign(hide, { form: false, lock: false, record: '', as: undefined, listed: false });
		const em = app.panel.getOrm().em.fork();
		await em.nativeDelete('Order', {});
		await em.nativeDelete('Customer', {});
		jane = em.create('Customer', { name: 'Jane', email: EMAIL });
		zoe = em.create('Customer', { name: 'Zoe', email: 'zoe@example.com' });
		order = em.create('Order', { title: 'Lamp' });
		await em.flush();
	});

	const post = async (path: string, body: unknown) => {
		const res = await app.post(path, body);
		const { data, requestId: _request, ...rest } = (await res.json()) as any;
		// A new record has its own key
		const { id: _id, _id: _objectId, __key, ...record } = data ?? {};
		return JSON.stringify({ status: res.status, ...rest, record });
	};
	/** The one answer to every guess (and to `more`), or the different ones. */
	const answers = async (path: string, body: (email: string) => unknown, more: string[] = []) => {
		const all = new Set<string>();
		for (const email of [...GUESSES, ...more]) all.add(await post(path, body(email)));
		return [...all];
	};
	const emails = async () =>
		(
			await app.panel
				.getOrm()
				.em.fork()
				.find('Customer', {}, { orderBy: { id: 'asc' } })
		).map((c: any) => c.email);

	for (const kind of ['form', 'lock'] as const) {
		it(`gives every guess the same answer: ${kind === 'form' ? 'not in the form' : 'locked in the form'}`, async () => {
			hide[kind] = true;
			const update = await answers(`/people/update/${jane.id}`, email => ({ name: 'Jane', email }), [
				'full@example.com',
			]);
			expect(update).toHaveLength(1);
			expect(update[0]).toContain('"status":200');
			expect(await emails()).toEqual([EMAIL, 'zoe@example.com']);

			const create = await answers('/people', email => ({ name: 'New', email }), ['full@example.com']);
			expect(create).toHaveLength(1);
			expect(create[0]).toContain('"status":201');
			const related = await answers(`/orders/${order.id}/relations/people`, email => ({ name: 'New', email }), [
				'full@example.com',
			]);
			expect(related).toHaveLength(1);
			expect(related[0]).toContain('"status":201');
			expect((await emails()).slice(2).every(email => email === null)).toBe(true);
		});
	}

	it('gives every guess the same answer: taken out of the record', async () => {
		hide.record = 'all';
		const update = await answers(`/people/update/${jane.id}`, email => ({ name: 'Jane', email }));
		expect(update).toHaveLength(1);
		expect(update[0]).toContain('"rule":"masked"');
		expect(await emails()).toEqual([EMAIL, 'zoe@example.com']);
	});

	it('gives every guess the same answer: replaced in the record', async () => {
		hide.record = 'all';
		for (const as of [null, '', 'hidden']) {
			hide.as = as;
			const update = await answers(`/people/update/${jane.id}`, email => ({ name: 'Jane', email }));
			expect(update).toHaveLength(1);
			expect(update[0]).toContain('"rule":"masked"');
		}
	});

	it('a rule that compares with the field does not tell the value', async () => {
		for (const form of [false, true]) {
			hide.form = form;
			const update = await answers(`/people/update/${jane.id}`, note => ({ note }), [EMAIL, 'jane@example.com']);
			// A mask is refused as one; the right address is as wrong as any other
			expect(update).toHaveLength(2);
			expect(update[1]).toContain('"rule":"same"');
		}
		// Compared as usual when both are sent
		expect(await post(`/people/update/${jane.id}`, { email: 'a@b.co', note: 'a@b.co' })).toContain('"status":200');
		expect(await post(`/people/update/${jane.id}`, { email: 'a@b.co', note: 'b@b.co' })).toContain('"rule":"same"');
	});

	it('an action takes the mask of a field only the list shows', async () => {
		Object.assign(hide, { record: 'all', listed: true });
		const formData = { email: MASKED };
		const res = await post('/people/actions', { action: 'mail', data: { recordIds: [String(jane.id)], formData } });
		expect(res).toContain('"status":200');
		expect(handled).toEqual([{}]);
	});

	it('gives every guess the same answer in an action', async () => {
		const run = (action: string, recordIds: unknown[]) =>
			answers('/people/actions', email => ({
				action,
				data: { recordIds: recordIds.map(String), formData: { email } },
			}));
		for (const way of [{ form: true }, { record: 'all' }]) {
			Object.assign(hide, { form: false, record: '' }, way);
			for (const [action, ids] of [
				['mail', [jane.id]],
				['plain', [jane.id]],
				['mailAll', [zoe.id, jane.id]],
			] as const) {
				const res = await run(action, [...ids]);
				expect(res, `${action} ${JSON.stringify(way)}`).toHaveLength(1);
				expect(res[0]).toContain('"rule":"masked"');
			}
		}
		// One of the records hides it: the action must not tell about that one
		Object.assign(hide, { form: false, record: jane.id });
		expect(await run('mailAll', [zoe.id, jane.id])).toHaveLength(1);
		expect(handled).toEqual([]);
	});

	it('a mask in a field the action form does not have is dropped', async () => {
		hide.form = true;
		const body = (iban: string) => ({
			action: 'mail',
			data: { recordIds: [String(jane.id)], formData: { iban, text: 'hi' } },
		});
		expect(await answers('/people/actions', body)).toHaveLength(1);
		expect(handled).toEqual(GUESSES.map(() => ({ text: 'hi' })));
	});

	it('an action takes what its form keeps of a value with masks, and what extraFields showed', async () => {
		const em = app.panel.getOrm().em.fork();
		await em.nativeUpdate('Customer', { id: jane.id }, { iban: IBAN });
		const run = (formData: unknown) =>
			post('/people/actions', { action: 'assign', data: { recordIds: [String(jane.id)], formData } });
		const formData = {
			assignee: { id: '1', name: 'Jane', email: MASKED },
			people: [{ name: 'a', email: MASKED }],
			iban: `${MASK}4567`,
		};
		expect(await run(formData)).toContain('"status":200');
		expect(handled).toEqual([{ assignee: '1', people: [{ name: 'a' }] }]);
		expect(await run({ people: [{ name: MASKED }] })).toContain('"rule":"masked"');
	});

	it('a hook still sees a related record of a locked field, without its masks', async () => {
		seen.length = 0;
		const customer = { id: jane.id, name: 'Jane', email: MASKED };
		expect(await post(`/orders/update/${order.id}`, { title: 'Lamp', customer })).toContain('"status":200');
		expect(seen).toEqual([{ title: 'Lamp', customer: { id: jane.id, name: 'Jane' } }]);
	});

	it('does not tell which dots a hidden field holds', async () => {
		await app.panel.getOrm().em.fork().nativeUpdate('Customer', { id: jane.id }, { email: 'menu •• closed' });
		hide.record = 'all';
		const update = (email: string) => post(`/people/update/${jane.id}`, { email });
		expect(await update('menu •• closed')).toBe(await update('menu •• open'));
	});

	it('changes nothing for a user who is shown the mask', async () => {
		const run = (path: string, body: unknown) => post(path, body);
		expect(await run(`/people/update/${jane.id}`, { name: 'Janet', email: MASKED })).toContain('"status":200');
		expect(await run(`/people/update/${jane.id}`, { email: GUESSES[1] })).toContain('"rule":"masked"');
		const action = (email: string) => ({
			action: 'mailAll',
			data: { recordIds: [String(zoe.id), String(jane.id)], formData: { email } },
		});
		expect(await run('/people/actions', action(MASKED))).toContain('"status":200');
		expect(await run('/people/actions', action(GUESSES[1]))).toContain('"rule":"masked"');
		expect(handled).toEqual([{}]);
		expect(await emails()).toEqual([EMAIL, 'zoe@example.com']);
	});
});

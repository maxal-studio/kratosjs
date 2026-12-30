import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	Action,
	BaseResource,
	FormBuilder,
	mask,
	Panel,
	Section,
	TableBuilder,
	TextColumn,
	TextInput,
	ToggleColumn,
} from '../src';
import { fieldsShownTo } from '../src/panel/recordAccess';
import { InMemoryHttpAdapter } from '../src/http/testing';

/** Gamnoid #61: "View" of a resource without a form said "No fields to display". */
const key = { type: 'integer', primary: true, autoincrement: true };
const text = { type: 'string', nullable: true };
const Person = new EntitySchema<any>({
	name: 'RpPerson',
	properties: { id: key, name: text, password: text } as any,
});
const Log = new EntitySchema<any>({
	name: 'RpLog',
	properties: {
		id: key,
		title: text,
		salary: text,
		email: text,
		internal: text,
		notes: text,
		done: { type: 'boolean', default: false },
		person: { kind: 'm:1', entity: () => Person, nullable: true },
	} as any,
});

const table = () =>
	TableBuilder.make()
		.columns([
			TextColumn.make('title')
				.label('What')
				.formatStateUsing((value: string) => `«${value}»`),
			TextColumn.make('salary'),
			TextColumn.make('email'),
			TextColumn.make('person.name').label('Who').deeplink({ resource: 'people', idField: 'person' }),
			ToggleColumn.make('done'),
			TextColumn.make('internal').hidden(),
		])
		.populate([{ path: 'person', select: 'name' }])
		.actions([Action.make('check')]);
const maskedFields = { email: mask.email({ reveal: {} }) };
const hooks = () => ({ onReveal: [() => undefined] });

class PersonResource extends BaseResource {
	static slug = 'people';
	static entity = Person;
	static form = () => FormBuilder.make().schema([TextInput.make('name')]);
	static table = () => TableBuilder.make().columns([TextColumn.make('name')]);
	static relations = () => [{ name: 'pay', resource: PayResource, foreignKey: 'person' }] as any;
}
class LogResource extends BaseResource {
	static slug = 'logs';
	static entity = Log;
	static readOnly = true;
	static table = table;
	static maskedFields = maskedFields;
	static hooks = hooks as any;
}
/** Its rows and titles hold more than its columns do. */
class PayResource extends LogResource {
	static slug = 'pay';
	static recordTitleAttribute = 'salary';
	static maskedFields = undefined as any;
	static globallySearchableAttributes = ['title'];
	static table = () =>
		TableBuilder.make()
			.extraFields(['salary', 'notes'])
			.columns([
				TextColumn.make('title').searchable(),
				TextColumn.make('salary'),
				TextColumn.make('person.name').formatStateUsing((value: string) => value.toUpperCase()),
				TextColumn.make('person.password'),
			])
			.populate([{ path: 'person', select: 'name password' }]);
}
/** The same records with a page of their own beside the form. */
class DeskResource extends BaseResource {
	static slug = 'desk';
	static entity = Log;
	static form = () => FormBuilder.make().schema([TextInput.make('title')]);
	static view = () =>
		FormBuilder.make().schema([
			Section.make('More').schema([
				TextInput.make('notes')
					.label('Notes')
					.formatStateUsing((value: string) => value.toUpperCase()),
				TextInput.make('salary'),
				TextInput.make('email'),
			]),
		]);
	static table = () => TableBuilder.make().columns([TextColumn.make('title')]);
	static maskedFields = maskedFields;
	static hooks = hooks as any;
}

const ID = { id: 1, _id: 1 };
let panel: Panel;
/** What the user may reveal of a resource: the masked fields they see. */
const sees = async (slug: string) => {
	const registered = panel.getResource(slug)!;
	return [...(await fieldsShownTo(panel, registered, panel.createResourceInstance(registered), undefined))];
};
const adapter = new InMemoryHttpAdapter();
let hidden: string[] = [];
let filterRows: (record: any) => any = record => record;
const call = async (path: string, body?: unknown) => {
	const res = await fetch(`http://127.0.0.1:${adapter.getPort()}/kratosjs/api${path}`, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm({ driver: SqliteDriver, dbName: ':memory:', entities: [Person, Log], allowGlobalContext: true } as any, {
			migrate: false,
			updateSchema: true,
		})
		.resources([PersonResource, LogResource, PayResource, DeskResource]);
	const keep = (items: any[]): any[] =>
		items
			.filter(item => !hidden.includes(item.name))
			.map(item => (Array.isArray(item.schema) ? { ...item, schema: keep(item.schema) } : item));
	panel.registerTableSchemaFilterHook(async schema => ({ ...schema, columns: keep(schema.columns) }));
	panel.registerFormSchemaFilterHook(async schema => ({ ...schema, components: keep(schema.components) }));
	panel.registerDataFilterHook(async records => records.map(filterRows).filter(Boolean));
	await panel.start(0);
	const em = panel.getEm().fork();
	const person = em.create(Person, { name: 'Ann', password: 'hash' });
	em.create(Log, {
		title: 'Paid',
		salary: '900',
		email: 'ann@x.test',
		internal: 'i',
		notes: 'n',
		done: false,
		person,
	});
	await em.flush();
});
afterAll(() => adapter.close());
beforeEach(() => {
	hidden = [];
	filterRows = record => record;
});

describe('a resource without a form', () => {
	it("its record's page has the columns of the list, with formatters, masks, relations and links", async () => {
		const { body } = await call('/logs/1?view=1&actions=1');
		expect(body.data).toEqual({
			...ID,
			title: '«Paid»',
			salary: '900',
			email: 'a••••••@x.test',
			'person.name': 'Ann',
			done: false,
			__links: { 'person.name': '1' },
		});
		expect(JSON.stringify(body)).not.toMatch(/hash|ann@x|"internal"|"notes"/);

		const { schema } = (await call('/logs/schema/form')).body;
		expect(schema.viewColumns.map((column: any) => [column.name, column.label])).toEqual([
			['title', 'What'],
			['salary', undefined],
			['email', undefined],
			['person.name', 'Who'],
			['done', undefined],
		]);
		expect(schema.viewColumns[2].masked).toBe(true);
	});

	it('never holds a field whose column the user may not see', async () => {
		hidden = ['salary', 'person.name', 'email'];
		const { body } = await call('/logs/1?view=1');
		expect(body.data).toEqual({ ...ID, title: '«Paid»', done: false });
		const { schema } = (await call('/logs/schema/form')).body;
		expect(schema.viewColumns.map((column: any) => column.name)).toEqual(['title', 'done']);
		expect(await sees('logs')).toEqual(['title', 'done', 'internal']);
	});

	it('a related column has its value in the list too', async () => {
		const [row] = (await call('/logs/list', {})).body.data;
		expect(row['person.name']).toBe('Ann');
	});

	it('a column taken away is in no answer: not in a row, as an extra field, or as the title', async () => {
		const answers = () =>
			Promise.all([
				call('/pay/1?view=1'),
				call('/pay/list', {}),
				call('/people/1/relations/pay/list', {}),
				call('/global-search', { query: 'Paid' }),
			]);
		const [page, list, related] = await answers();
		expect(page.body.metadata.recordTitle).toBe('900');
		for (const row of [page.body.data, list.body.data[0], related.body.data[0]]) {
			expect(row).toMatchObject({ salary: '900', notes: 'n', 'person.name': 'ANN', 'person.password': 'hash' });
		}
		hidden = ['salary', 'person.password'];
		const cut = await answers();
		for (const { status, body } of cut) {
			expect(status).toBe(200);
			expect(JSON.stringify(body)).not.toMatch(/900|"hash"/);
		}
		expect(cut[1].body.data[0]).toMatchObject({ title: 'Paid', notes: 'n', 'person.name': 'ANN' });
	});

	it('follows the data filter', async () => {
		filterRows = ({ salary: _salary, ...record }) => record;
		expect((await call('/logs/1?view=1')).body.data).not.toHaveProperty('salary');
		filterRows = () => undefined;
		expect((await call('/logs/1?view=1')).status).toBe(403);
	});

	it('answers the id alone where the form is asked for', async () => {
		expect((await call('/logs/1')).body.data).toEqual(ID);
	});

	it('offers no "View" when nothing would be shown', async () => {
		expect((await call('/logs/schema/table')).body.canView).toBe(true);
		hidden = ['title', 'salary', 'email', 'person.name', 'done', 'internal'];
		expect((await call('/logs/schema/table')).body.canView).toBe(false);
	});
});

describe('view()', () => {
	it('is what the page shows; the form stays what is edited', async () => {
		expect((await call('/desk/1?view=1')).body.data).toEqual({
			...ID,
			notes: 'N',
			salary: '900',
			email: 'a••••••@x.test',
		});
		expect((await call('/desk/1')).body.data).toEqual({ ...ID, title: 'Paid' });
		const { schema } = (await call('/desk/schema/form')).body;
		expect(schema.components.map((c: any) => c.name)).toEqual(['title']);
		expect(schema.view.components[0].schema.map((c: any) => c.name)).toEqual(['notes', 'salary', 'email']);
		expect(schema.view.components[0].schema[2].masked).toBe(true);
		expect(schema).not.toHaveProperty('viewColumns');
	});

	it('follows the rights of its fields, and its masked fields can be revealed', async () => {
		expect(await sees('desk')).toContain('email');
		hidden = ['salary', 'email'];
		expect((await call('/desk/1?view=1')).body.data).toEqual({ ...ID, notes: 'N' });
		expect(await sees('desk')).not.toContain('email');
	});

	it('cannot be written through', async () => {
		await call('/desk/update/1', { title: 'Paid', notes: 'changed' });
		expect((await call('/desk/1?view=1')).body.data.notes).toBe('N');
	});
});

import { EntitySchema, MikroORM } from '@mikro-orm/core';
import { MongoDriver } from '@mikro-orm/mongodb';
import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Resource, TableBuilder, TextInput, type ResourceHandlers } from '../src';
import { MikroOrmAdapter } from '../src/adapters/database/MikroOrmAdapter';

/**
 * Gamnoid #25 on MongoDB: the handlers run inside `em.transactional()`, which MongoDB allows
 * on a replica set only. On a replica set the writes commit together and roll back together,
 * the stored row (an ObjectId key) is read again for the answer, and a `scope` hook (Gamnoid
 * #40) still guards the update. On a standalone server the write fails loudly (it is never
 * done outside a transaction).
 */
const Save = new EntitySchema<any>({
	name: 'Save',
	properties: {
		_id: { type: 'ObjectId', primary: true },
		id: { type: 'string', serializedPrimaryKey: true },
		slot: { type: 'string' },
		owner: { type: 'string', nullable: true },
		revision: { type: 'number', default: 0 },
	} as any,
});
const Ledger = new EntitySchema<any>({
	name: 'Ledger',
	properties: {
		_id: { type: 'ObjectId', primary: true },
		id: { type: 'string', serializedPrimaryKey: true },
		entry: { type: 'string' },
	} as any,
});

const state = { fail: false };

class SaveResource extends BaseResource {
	static slug = 'saves';
	static entity = Save;
	static handlers: ResourceHandlers = {
		create: async ({ data, em }) => {
			em.create(Ledger, { entry: `create ${data.slot}` });
			const save = em.create(Save, { ...data, revision: 1 });
			await em.flush();
			if (state.fail) throw new Error('quota exceeded');
			return save;
		},
		update: async ({ id, data, em }) => {
			const save = await em.findOneOrFail(Save, { id });
			em.assign(save, { ...data, revision: save.revision + 1 });
			em.create(Ledger, { entry: `update ${id}` });
		},
		delete: async ({ ids, em }) => {
			await em.nativeDelete(Save, { id: { $in: ids } } as any);
			em.create(Ledger, { entry: `delete ${ids.length}` });
		},
	};
}

const form = FormBuilder.make()
	.schema([TextInput.make('slot'), TextInput.make('owner')])
	.toJSON() as any;
const table = TableBuilder.make().toJSON() as any;

async function start(uri: string) {
	const orm = await MikroORM.init({
		driver: MongoDriver,
		clientUrl: uri,
		dbName: 'handlers',
		entities: [Save, Ledger],
		allowGlobalContext: true,
		ensureIndexes: false,
	});
	const adapter = new MikroOrmAdapter(orm, Save, ['slot']);
	const resource = (hooks = {}) =>
		new Resource({ adapter, formSchema: form, tableSchema: table, hooks, resourceClass: SaveResource });
	return { orm, resource };
}

describe('resource handlers on a MongoDB replica set', () => {
	let replSet: MongoMemoryReplSet;
	let orm: MikroORM;
	let resource: Awaited<ReturnType<typeof start>>['resource'];
	const entries = async () => (await orm.em.fork().find(Ledger, {})).map((l: any) => l.entry).sort();

	beforeAll(async () => {
		replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
		({ orm, resource } = await start(replSet.getUri()));
		// Collections exist before a transaction writes into them
		await orm.em.getDriver().getConnection().createCollection('save');
		await orm.em.getDriver().getConnection().createCollection('ledger');
	}, 60_000);
	afterAll(async () => {
		await orm?.close(true);
		await replSet?.stop();
	});

	it('create commits the handler writes together and answers the stored row', async () => {
		const { data } = await resource().create({ slot: 'one' });
		expect(data).toMatchObject({ slot: 'one', revision: 1 });
		expect(typeof data.id).toBe('string');
		expect(await entries()).toContain('create one');
	});

	it('a handler that throws rolls back every write', async () => {
		state.fail = true;
		try {
			await expect(resource().create({ slot: 'two' })).rejects.toThrow('quota exceeded');
		} finally {
			state.fail = false;
		}
		expect(await entries()).not.toContain('create two');
		expect(await orm.em.fork().findOne(Save, { slot: 'two' })).toBeNull();
	});

	it('update and delete go through the handlers; a scope still guards the update', async () => {
		const { data } = await resource().create({ slot: 'three', owner: 'a' });
		const updated = await resource().update(data.id, { slot: 'three!' });
		expect(updated.data).toMatchObject({ slot: 'three!', revision: 2 });

		const scoped = resource({ scope: [() => ({ owner: 'b' })] });
		await expect(scoped.update(data.id, { slot: 'x' })).rejects.toMatchObject({ status: 404 });
		expect((await orm.em.fork().findOne(Save, { id: data.id }))?.slot).toBe('three!');

		await resource().delete([data.id]);
		expect(await orm.em.fork().findOne(Save, { id: data.id })).toBeNull();
		expect(await entries()).toEqual(expect.arrayContaining([`update ${data.id}`, 'delete 1']));
	});
});

describe('resource handlers on a standalone MongoDB', () => {
	let mongod: MongoMemoryServer;
	let orm: MikroORM;
	let resource: Awaited<ReturnType<typeof start>>['resource'];

	beforeAll(async () => {
		mongod = await MongoMemoryServer.create();
		({ orm, resource } = await start(mongod.getUri()));
	});
	afterAll(async () => {
		await orm?.close(true);
		await mongod?.stop();
	});

	it('fail loudly (transactions need a replica set) and write nothing', async () => {
		await expect(resource().create({ slot: 'solo' })).rejects.toThrow(/replica set|transaction|retryable writes/i);
		expect(await orm.em.fork().findOne(Save, { slot: 'solo' })).toBeNull();
	});
});

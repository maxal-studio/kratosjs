import { EntitySchema, MikroORM } from '@mikro-orm/core';
import { MongoDriver } from '@mikro-orm/mongodb';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MikroOrmAdapter } from '../src/adapters/database/MikroOrmAdapter';
import { Author, Post } from './entities.mongo';
import { runAdapterSuite } from './adapterSuite';

/** A collection keyed by its own string `_id` (a slug), not an ObjectId. */
const Country = new EntitySchema<any>({
	name: 'Country',
	properties: {
		_id: { type: 'string', primary: true },
		name: { type: 'string' },
	} as any,
});

/** Required, and unique under a name that `Country` has too. */
const Audit = new EntitySchema<any>({
	name: 'Audit',
	properties: {
		_id: { type: 'string', primary: true },
		name: { type: 'string', unique: true },
		age: { type: 'number' },
	} as any,
});

let mongod: MongoMemoryServer;
let orm: MikroORM;

beforeAll(async () => {
	mongod = await MongoMemoryServer.create();
	orm = await MikroORM.init({
		driver: MongoDriver,
		clientUrl: mongod.getUri(),
		dbName: 'kratosjs-test',
		entities: [Author, Post, Country, Audit],
		allowGlobalContext: true,
		ensureIndexes: false,
	});
});

afterAll(async () => {
	if (orm) {
		await orm.close(true);
	}
	if (mongod) {
		await mongod.stop();
	}
});

describe('MikroOrmAdapter (MongoDB)', () => {
	runAdapterSuite(() => ({ orm, isMongo: true }));
});

// Gamnoid #44: only an id that cannot be an ObjectId key is "not found" without a query; a
// string `_id` key is any string
describe('MikroOrmAdapter (MongoDB) with a string _id', () => {
	it('finds records by a key that is not an ObjectId', async () => {
		const em = orm.em.fork();
		em.create(Country, { _id: 'al', name: 'Albania' });
		em.create(Country, { _id: 'it', name: 'Italy' });
		await em.flush();
		const adapter = new MikroOrmAdapter(orm, Country, ['name']);
		expect((await adapter.findById('al'))?.name).toBe('Albania');
		expect((await adapter.findByIds(['it', 'al', 'xx'])).map((r: any) => r.name)).toEqual(['Italy', 'Albania']);
		expect(await adapter.findById('al', { scope: { name: 'Italy' } })).toBeNull();
	});
});

// Gamnoid #68: a refused value answers with its field on MongoDB too
describe('MikroOrmAdapter (MongoDB) refuses a value', () => {
	const failure = async (write: Promise<unknown>) => write.then(() => undefined).catch(error => error);

	it('a required number left empty', async () => {
		const audits = new MikroOrmAdapter(orm, Audit);
		const data = { _id: 'a', name: 'n', age: '' };
		const error = await failure(audits.create(data));
		expect(audits.explainError(error, 'save', data)).toMatchObject({ field: 'age', rule: 'required' });
		orm.em.clear();
	});

	it("a taken value, and not that of another collection's record", async () => {
		await orm.em.getCollection('audit').createIndex({ name: 1 }, { unique: true });
		const audits = new MikroOrmAdapter(orm, Audit);
		await audits.create({ _id: 'b', name: 'same', age: '1' });
		const error = await failure(audits.create({ _id: 'c', name: 'same', age: '1' }));
		orm.em.clear();
		expect(audits.explainError(error, 'save')).toMatchObject({ field: 'name', rule: 'unique', cause: error });
		expect(new MikroOrmAdapter(orm, Country).explainError(error, 'save')).toBe(error);
	});
});

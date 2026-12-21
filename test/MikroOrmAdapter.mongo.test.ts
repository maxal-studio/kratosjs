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

let mongod: MongoMemoryServer;
let orm: MikroORM;

beforeAll(async () => {
	mongod = await MongoMemoryServer.create();
	orm = await MikroORM.init({
		driver: MongoDriver,
		clientUrl: mongod.getUri(),
		dbName: 'kratosjs-test',
		entities: [Author, Post, Country],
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

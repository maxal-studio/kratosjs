/** The adapter suite on PostgreSQL and MySQL, when TEST_POSTGRES_URL / TEST_MYSQL_URL are set. */
import { MikroORM } from '@mikro-orm/core';
import { MySqlDriver } from '@mikro-orm/mysql';
import { PostgreSqlDriver } from '@mikro-orm/postgresql';
import { afterAll, beforeAll, describe } from 'vitest';
import { runAdapterSuite } from './adapterSuite';
import { Author, Post } from './entities.sql';

describe.each([
	['PostgreSQL', PostgreSqlDriver, process.env.TEST_POSTGRES_URL],
	['MySQL', MySqlDriver, process.env.TEST_MYSQL_URL],
] as const)('MikroOrmAdapter (%s)', (_, driver, clientUrl) => {
	describe.runIf(clientUrl)('server', () => {
		let orm: MikroORM;

		beforeAll(async () => {
			orm = await MikroORM.init({ driver, clientUrl, entities: [Author, Post], allowGlobalContext: true } as any);
			await orm.schema.refresh();
		});

		afterAll(() => orm.close(true));

		runAdapterSuite(() => ({ orm, isMongo: false }));
	});
});

/**
 * A database of its own for every test file that runs on PostgreSQL or MySQL (TEST_POSTGRES_URL,
 * TEST_MYSQL_URL). The files run at the same time and drop the tables they use, so in one
 * database they broke each other now and then. Does nothing without those URLs.
 */
import { basename } from 'node:path';
import { expect } from 'vitest';

const nameOf = (testPath: string) =>
	basename(testPath)
		.replace(/\.test\.tsx?$/, '')
		.replace(/\W+/g, '_')
		.toLowerCase();

async function ownDatabase(variable: string, create: (url: string, name: string) => Promise<void>): Promise<void> {
	const shared = process.env[`${variable}_SHARED`] ?? process.env[variable];
	const { testPath } = expect.getState();
	if (!shared || !testPath) return;
	const url = new URL(shared);
	const name = `${url.pathname.slice(1)}_${nameOf(testPath)}`;
	await create(shared, name);
	url.pathname = `/${name}`;
	process.env[`${variable}_SHARED`] = shared;
	process.env[variable] = url.toString();
}

await ownDatabase('TEST_POSTGRES_URL', async (url, name) => {
	const { default: pg } = await import('pg');
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	try {
		const { rowCount } = await client.query('select 1 from pg_database where datname = $1', [name]);
		if (!rowCount) await client.query(`create database "${name}"`);
	} finally {
		await client.end();
	}
});

await ownDatabase('TEST_MYSQL_URL', async (url, name) => {
	const { createConnection } = await import('mysql2/promise');
	const connection = await createConnection(url);
	try {
		await connection.query(`create database if not exists \`${name}\``);
	} finally {
		await connection.end();
	}
});

import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author } from './entities.sql';

class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
}

const env = process.env.NODE_ENV;
afterEach(() => {
	process.env.NODE_ENV = env;
	vi.restoreAllMocks();
});

async function startPanel(): Promise<Panel> {
	const panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Author], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource]);
	await panel.start(0);
	return panel;
}

describe('start() without auth', () => {
	it('warns in production that the admin API is open', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		process.env.NODE_ENV = 'production';
		const panel = await startPanel();
		await panel.stop();
		await panel.getOrm().close(true);
		expect(warn.mock.calls.some(call => String(call[0]).includes('panel.auth() is not configured'))).toBe(true);
	});

	it('stays quiet in development', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		process.env.NODE_ENV = 'test';
		const panel = await startPanel();
		await panel.stop();
		await panel.getOrm().close(true);
		expect(warn.mock.calls.some(call => String(call[0]).includes('panel.auth() is not configured'))).toBe(false);
	});
});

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

async function startPanel(configure?: (panel: Panel) => void): Promise<Panel> {
	const panel = Panel.make('admin')
		.httpAdapter(new InMemoryHttpAdapter())
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Author], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource]);
	configure?.(panel);
	await panel.start(0);
	return panel;
}

describe('start() without auth', () => {
	// 5.0: refused (4.x only warned); panel.auth(false) says "no sign-in on purpose"
	it('refuses to start in production with an open admin API, unless panel.auth(false)', async () => {
		process.env.NODE_ENV = 'production';
		await expect(startPanel()).rejects.toThrow(/panel\.auth\(\) is not configured.*panel\.auth\(false\)/);
		const panel = await startPanel(p => p.auth(false));
		await panel.stop();
		await panel.getOrm().close(true);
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

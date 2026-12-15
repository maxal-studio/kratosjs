import { SqliteDriver } from '@mikro-orm/sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Page, Panel, TableBuilder, TextColumn, TextInput, defaultErrorBody } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * The panel's own controllers (records, relations, actions, pages, media) answer refusals
 * and missing records in the panel's error shape: a `code`, the request id, and through
 * `panel.http({ formatError })`. They answered `{ message }` only.
 */
class AuthorResource extends BaseResource {
	static slug = 'authors';
	static entity = Author;
	static canDelete = false;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name'), TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
}

class Locked extends Page {
	static slug = 'locked';
	static title = 'Locked';
}

let panel: Panel;
let adapter: InMemoryHttpAdapter;
let api: string;

beforeAll(async () => {
	adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.http({ formatError: info => ({ ...defaultErrorBody(info), formatted: true }) })
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Author], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([AuthorResource])
		.pages([Locked]);
	panel.registerPageAccessCheckHook(() => false);
	await panel.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api`;
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

async function call(method: string, path: string, body?: unknown) {
	const res = await fetch(`${api}${path}`, {
		method,
		headers: { 'Content-Type': 'application/json' },
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	});
	return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('controller errors', () => {
	it.each([
		['a missing record', 'GET', '/authors/999', undefined, 404, 'not_found'],
		['a refused operation', 'POST', '/authors/bulk-delete', { ids: [1] }, 403, 'forbidden'],
		['an action without a name', 'POST', '/authors/actions', { data: {} }, 400, 'bad_request'],
		['an unknown action', 'POST', '/authors/actions', { action: 'nope', data: {} }, 404, 'not_found'],
		['a refused page', 'GET', '/pages/locked', undefined, 403, 'forbidden'],
		['an unknown page', 'GET', '/pages/missing', undefined, 404, 'not_found'],
	])('answers %s in the panel error shape', async (_label, method, path, body, status, code) => {
		const res = await call(method, path, body);
		expect(res.status).toBe(status);
		expect(res.body).toMatchObject({ code, formatted: true });
		expect(typeof res.body.message).toBe('string');
		expect(typeof res.body.requestId).toBe('string');
	});
});

describe('a formatError that fails', () => {
	it('answers with the default body instead of leaving the request open', async () => {
		const other = new InMemoryHttpAdapter();
		const broken = Panel.make('admin')
			.httpAdapter(other)
			.adminClient(false)
			// returns the request: circular, cannot be sent as JSON
			.http({ formatError: (_info, req) => ({ req }) });
		broken.route('get', '/boom', () => {
			throw new Error('kaboom');
		});
		await broken.start(0);
		try {
			const res = await fetch(`http://127.0.0.1:${other.getPort()}/boom`, { signal: AbortSignal.timeout(5000) });
			expect(res.status).toBe(500);
			expect(await res.json()).toMatchObject({ code: 'internal_error' });
		} finally {
			await broken.stop();
		}
	});
});

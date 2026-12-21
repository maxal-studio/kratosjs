import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, TableBuilder, TextColumn, TextInput } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * `panel.registerResourceHooks()` after the resource was registered re-added every hook set
 * registered before it, so the first plugin's handlers ran twice (three times after a third
 * call). Each set is now merged once, whenever it is registered.
 */
const Thing = new EntitySchema<any>({
	name: 'Thing',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
	} as any,
});

const calls: string[] = [];

class ThingResource extends BaseResource {
	static slug = 'things';
	static entity = Thing;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static hooks() {
		return { beforeList: [() => void calls.push('static')] };
	}
}

let app: SqlitePanel;

beforeAll(async () => {
	app = await startSqlitePanel([Thing], [], panel => {
		panel.registerResourceHooks(ThingResource as any, {
			beforeList: [() => void calls.push('before-registration')],
		});
		panel.resources([ThingResource]);
		panel.registerResourceHooks(ThingResource as any, { beforeList: [() => void calls.push('first')] });
		panel.registerResourceHooks(ThingResource as any, { beforeList: [() => void calls.push('second')] });
	});
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	calls.length = 0;
});

describe('registerResourceHooks', () => {
	it('runs every registered handler once, static hooks first', async () => {
		expect((await app.post('/things/list')).status).toBe(200);
		expect(calls).toEqual(['static', 'before-registration', 'first', 'second']);
	});
});

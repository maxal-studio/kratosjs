import { EntitySchema } from '@mikro-orm/core';
import { SqliteDriver } from '@mikro-orm/sqlite';
import { describe, expect, it } from 'vitest';
import { BaseResource, FormBuilder, Panel, Plugin, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { registerAuthStore } from '../src/auth/store';
import { OrmManager, relinkStaleRelations } from '../src/panel/OrmManager';

/**
 * Gamnoid #48: a second `Panel` in one process (a config reload, a test that restarts the
 * panel with a rotated secret) failed at entity discovery with "Duplicate table names are not
 * allowed: admin_permissions". The app's user entity is one module-level EntitySchema; a plugin
 * builds a fresh EntitySchema for its own table at every register() and points a relation on
 * the shared user entity at it once (the permissions plugin's `role`, patched only once per
 * process). The second panel's ORM then found both the stale target (through the user's
 * relation) and the fresh one: two schemas for one table.
 */
const Member = new EntitySchema<any>({
	name: 'Member',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		email: { type: 'string' },
	} as any,
});

class MemberResource extends BaseResource {
	static slug = 'members';
	static entity = Member;
	static form() {
		return FormBuilder.make().schema([TextInput.make('email')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('email')]);
	}
}

/** What the permissions plugin does: a fresh entity per register, a relation patched once. */
class RolesPlugin extends Plugin {
	getName() {
		return 'roles';
	}
	register(panel: Panel): void {
		const Role = new EntitySchema<any>({
			name: 'Role',
			tableName: 'admin_permissions',
			properties: {
				id: { type: 'number', primary: true, autoincrement: true },
				role: { type: 'string' },
			} as any,
		});
		panel.registerEntities([Role]);
		const user = Member as any;
		if (!user.meta.properties.role) {
			user.addProperty('role', undefined, { kind: 'm:1', entity: () => Role, nullable: true });
		}
	}
}

function makePanel(): { panel: Panel; adapter: InMemoryHttpAdapter } {
	const adapter = new InMemoryHttpAdapter();
	const panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([MemberResource])
		.plugins([new RolesPlugin()]);
	registerAuthStore((panel as any)._ormManager);
	return { panel, adapter };
}

async function roundTrip(panel: Panel): Promise<void> {
	const em = panel.getEm().fork();
	const Role = [...panel.getOrm().getMetadata()].find(meta => meta.className === 'Role')!.class;
	const role = em.create(Role, { role: 'editor' });
	em.create(Member, { email: 'a@example.com', role });
	await em.flush();
	const [member] = await panel
		.getEm()
		.fork()
		.find(Member, {}, { populate: ['role'] as any });
	expect((member as any).role.role).toBe('editor');
}

describe('a second panel in one process (Gamnoid #48)', () => {
	it('starts after the first one stopped, with plugin and auth entities', async () => {
		const first = makePanel();
		await first.panel.start(0);
		await roundTrip(first.panel);
		await first.panel.stop({ closeDatabase: true });

		const second = makePanel();
		await second.panel.start(0);
		try {
			await roundTrip(second.panel);
			const names = [...second.panel.getOrm().getMetadata()].map(meta => meta.className);
			expect(names).toEqual(expect.arrayContaining(['KratosSession', 'KratosAccessToken']));
		} finally {
			await second.panel.stop({ closeDatabase: true });
		}
	});

	it('starts while the first one still runs', async () => {
		const first = makePanel();
		const second = makePanel();
		await first.panel.start(0);
		try {
			await second.panel.start(0);
			try {
				await roundTrip(second.panel);
				await roundTrip(first.panel);
			} finally {
				await second.panel.stop({ closeDatabase: true });
			}
		} finally {
			await first.panel.stop({ closeDatabase: true });
		}
	});
});

describe('relinkStaleRelations (Gamnoid #48) leaves other entities alone', () => {
	const tag = (tableName: string) =>
		new EntitySchema<any>({
			name: 'Tag',
			tableName,
			properties: {
				id: { type: 'number', primary: true, autoincrement: true },
				label: { type: 'string' },
			} as any,
		});

	// MikroORM allows two entities with one class name (two modules): a relation to one of
	// them must not move to the other's table
	it('does not move a relation to an entity of the same class name and another table', async () => {
		const TagA = tag('a_tags');
		const TagB = tag('b_tags');
		const Post = new EntitySchema<any>({
			name: 'Post',
			properties: {
				id: { type: 'number', primary: true, autoincrement: true },
				tag: { kind: 'm:1', entity: () => TagA, nullable: true },
			} as any,
		});
		relinkStaleRelations([Post, TagB]);
		expect((Post.meta.properties as any).tag.entity()).toBe(TagA);
		relinkStaleRelations([Post, TagB, TagA]);
		expect((Post.meta.properties as any).tag.entity()).toBe(TagA);

		const manager = new OrmManager();
		manager.configure(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Post, TagB], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		);
		await manager.initialize([]);
		try {
			const post = [...manager.getOrm().getMetadata()].find(meta => meta.className === 'Post')!;
			expect(post.properties.tag.targetMeta!.tableName).toBe('a_tags');
		} finally {
			await manager.getOrm().close(true);
		}
	});

	it('re-points a stale target of the same class name and table', () => {
		const stale = tag('tags');
		const fresh = tag('tags');
		const Post = new EntitySchema<any>({
			name: 'Post',
			properties: {
				id: { type: 'number', primary: true, autoincrement: true },
				tag: { kind: 'm:1', entity: () => stale, nullable: true },
			} as any,
		});
		relinkStaleRelations([Post, fresh]);
		expect((Post.meta.properties as any).tag.entity()).toBe(fresh);
	});
});

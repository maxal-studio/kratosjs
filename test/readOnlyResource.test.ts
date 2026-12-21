import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Action, BaseResource, FormBuilder, TableBuilder, TextColumn, TextInput } from '../src';
import { startSqlitePanel, type SqlitePanel } from './sqlitePanel';

/**
 * Gamnoid #24: `static readOnly = true` makes a resource list/view/export only: create, edit,
 * delete and bulk delete are refused (and reported off, so the admin hides their controls),
 * whatever a plugin's capabilitiesFilter says; actions still run. A database permission error
 * on a write (PostgreSQL 42501, MySQL 1142: an append-only table's trigger) answers 403
 * `read_only` instead of a 500.
 */
const Audit = new EntitySchema<any>({
	name: 'Audit',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		event: { type: 'string' },
		subjectId: { type: 'number', nullable: true },
	} as any,
});
const Subject = new EntitySchema<any>({
	name: 'Subject',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		name: { type: 'string' },
	} as any,
});

const state = { ran: false };

class AuditResource extends BaseResource {
	static slug = 'audit';
	static entity = Audit;
	static readOnly = true;
	static form() {
		return FormBuilder.make().schema([TextInput.make('event')]);
	}
	static table() {
		return TableBuilder.make()
			.columns([TextColumn.make('event')])
			.actions([Action.make('replay')]);
	}
	static actions() {
		return {
			replay: async () => {
				state.ran = true;
				return { success: true };
			},
		};
	}
}

class SubjectResource extends BaseResource {
	static slug = 'subjects';
	static entity = Subject;
	static form() {
		return FormBuilder.make().schema([TextInput.make('name')]);
	}
	static table() {
		return TableBuilder.make().columns([TextColumn.make('name')]);
	}
	static relations() {
		return [{ name: 'audit', resource: AuditResource, localKey: 'id', foreignKey: 'subjectId' }] as any;
	}
}

let app: SqlitePanel;
let auditId: number;
let subjectId: number;

beforeAll(async () => {
	app = await startSqlitePanel([Audit, Subject], [AuditResource, SubjectResource], panel => {
		// A plugin that grants everything cannot reopen the writes
		panel.registerCapabilitiesFilterHook(() => ({
			canCreate: true,
			canEdit: true,
			canDelete: true,
			canView: true,
		}));
	});
	const em = app.panel.getEm().fork();
	const audit = em.create(Audit, { event: 'login' });
	const subject = em.create(Subject, { name: 'S' });
	await em.flush();
	auditId = audit.id;
	subjectId = subject.id;
});

afterAll(async () => {
	await app.close();
});

beforeEach(() => {
	state.ran = false;
});

describe('a read-only resource', () => {
	it('refuses create, update, delete and bulk delete', async () => {
		expect((await app.post('/audit', { event: 'x' })).status).toBe(403);
		expect((await app.post(`/audit/update/${auditId}`, { event: 'y' })).status).toBe(403);
		expect((await app.post('/audit/bulk-delete', { ids: [auditId] })).status).toBe(403);
		const row = await app.panel.getEm().fork().findOne(Audit, { id: auditId });
		expect(row?.event).toBe('login');
	});

	it('refuses media uploads and deletes on its routes (the inline edit is the update route)', async () => {
		const file = Buffer.from('x').toString('base64');
		const upload = await app.post('/audit/media/upload', { file, filename: 'a.txt', fieldName: 'event' });
		expect(upload.status).toBe(403);
		expect((await app.post('/audit/media/delete', { key: 'a.txt' })).status).toBe(403);
	});

	it('refuses direct Resource writes, even with a handler', async () => {
		const instance = app.panel.createResourceInstance(app.panel.getResource('audit')!);
		(AuditResource as any).handlers = { create: () => ({ id: 1 }), delete: () => undefined };
		try {
			await expect(instance.create({ event: 'x' })).rejects.toMatchObject({ status: 403, code: 'read_only' });
			await expect(instance.update(auditId, { event: 'x' })).rejects.toMatchObject({ status: 403 });
			await expect(instance.delete([auditId])).rejects.toMatchObject({ status: 403 });
		} finally {
			delete (AuditResource as any).handlers;
		}
		expect((await app.panel.getEm().fork().findOne(Audit, { id: auditId }))?.event).toBe('login');
	});

	it('refuses a relation create into it', async () => {
		expect((await app.post(`/subjects/${subjectId}/relations/audit`, { event: 'x' })).status).toBe(403);
	});

	it('reports the writes off and still lists, views and runs actions', async () => {
		const schema = await (await app.get('/audit/schema/table')).json();
		expect(schema).toMatchObject({ canCreate: false, canEdit: false, canDelete: false, canView: true });
		expect((await app.post('/audit/list')).status).toBe(200);
		expect((await app.get(`/audit/${auditId}`)).status).toBe(200);
		const res = await app.post('/audit/actions', { action: 'replay', data: { recordIds: [auditId] } });
		expect(res.status).toBe(200);
		expect(state.ran).toBe(true);
	});
});

describe('a database permission error on a write', () => {
	const permissionError = (fields: Record<string, unknown>) =>
		Object.assign(new Error('permission denied for table subject'), fields);

	it('PostgreSQL 42501 on update answers 403 read_only', async () => {
		const adapter = app.panel.getResource('subjects')!.adapter;
		const spy = vi.spyOn(adapter, 'update').mockRejectedValueOnce(permissionError({ code: '42501' }));
		const res = await app.post(`/subjects/update/${subjectId}`, { name: 'T' });
		spy.mockRestore();
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe('read_only');
	});

	it('MySQL 1142 on delete answers 403 read_only', async () => {
		const adapter = app.panel.getResource('subjects')!.adapter;
		const spy = vi.spyOn(adapter, 'delete').mockRejectedValueOnce(permissionError({ errno: 1142 }));
		const res = await app.post('/subjects/bulk-delete', { ids: [subjectId] });
		spy.mockRestore();
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe('read_only');
	});
});

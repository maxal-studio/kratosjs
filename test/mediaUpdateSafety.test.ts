import { SqliteDriver } from '@mikro-orm/sqlite';
import { EntitySchema } from '@mikro-orm/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
	BaseResource,
	FileUpload,
	FormBuilder,
	LocalMediaAdapter,
	Panel,
	TableBuilder,
	TextColumn,
	TextInput,
} from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

/**
 * A rejected update must not delete the record's current files: the files a
 * form removes are deleted only after the update succeeds.
 */
const Gallery = new EntitySchema<any>({
	name: 'Gallery',
	properties: {
		id: { type: 'number', primary: true, autoincrement: true },
		title: { type: 'string' },
		photo: { type: 'json', nullable: true },
	} as any,
});

class GalleryResource extends BaseResource {
	static slug = 'galleries';
	static entity = Gallery;

	static form() {
		return FormBuilder.make().schema([
			TextInput.make('title').required().min(3),
			FileUpload.make('photo').disk('local'),
		]);
	}

	static table() {
		return TableBuilder.make().columns([TextColumn.make('title')]);
	}
}

let tmp: string;
let panel: Panel;
let adapter: InMemoryHttpAdapter;
let api: string;

beforeAll(async () => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kratos-update-'));
	adapter = new InMemoryHttpAdapter();
	panel = Panel.make('admin')
		.httpAdapter(adapter)
		.adminClient(false)
		.mediaAdapters([new LocalMediaAdapter({ name: 'local', uploadPath: tmp, publicUrl: '/uploads' })])
		.orm(
			{ driver: SqliteDriver, dbName: ':memory:', entities: [Gallery], allowGlobalContext: true },
			{ migrate: false, updateSchema: true },
		)
		.resources([GalleryResource]);
	await panel.start(0);
	api = `http://127.0.0.1:${adapter.getPort()}/kratosjs/api/galleries`;
});

afterAll(async () => {
	await adapter.close();
	fs.rmSync(tmp, { recursive: true, force: true });
});

const post = (url: string, body: unknown) =>
	fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('media files on update', () => {
	it('keeps the current file when the update is rejected, removes it after a successful one', async () => {
		const photo = await panel.uploadMedia(Buffer.from('img'), { filename: 'a.png' });
		const filePath = path.join(tmp, photo.key);

		// A new key is stored only with the receipt of the upload
		const created = await post(api, { title: 'Summer', photo: { key: photo.key, receipt: photo.receipt } });
		expect(created.status).toBe(201);
		const body = await created.json();
		const recordId = body.data.id;
		expect(recordId).toBeDefined();

		// Invalid: title too short. The photo is removed in the same request.
		const rejected = await post(`${api}/update/${recordId}`, { title: 'ab', photo: null });
		expect(rejected.status).toBe(400);
		expect(fs.existsSync(filePath)).toBe(true);

		const accepted = await post(`${api}/update/${recordId}`, { title: 'Winter', photo: null });
		expect(accepted.status).toBe(200);
		expect(fs.existsSync(filePath)).toBe(false);
	});
});

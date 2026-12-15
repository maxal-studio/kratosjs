import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseResource, FormBuilder, Panel, TableBuilder, TextColumn, TextInput } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';
import { Author } from './entities.sql';

/**
 * KJS-12: a panel that only serves routes (no resources, no plugin entities, no
 * auth user entity) must start without panel.orm(); otherwise the error says why.
 */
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

describe('panel.start() without an ORM', () => {
	const adapters: InMemoryHttpAdapter[] = [];
	afterEach(async () => {
		await Promise.all(adapters.splice(0).map(a => a.close()));
		vi.restoreAllMocks();
	});

	it('starts and serves custom routes when nothing needs a database', async () => {
		const adapter = new InMemoryHttpAdapter();
		adapters.push(adapter);
		const panel = Panel.make('site').httpAdapter(adapter).adminClient(false);
		panel.route('get', '/health', (_req, reply) => reply.json({ ok: true }));
		await panel.start(0);

		const res = await fetch(`http://127.0.0.1:${adapter.getPort()}/health`);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
	});

	it('skips plugin boot() with a warning', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const boot = vi.fn();
		const adapter = new InMemoryHttpAdapter();
		adapters.push(adapter);
		const panel = Panel.make('site')
			.httpAdapter(adapter)
			.adminClient(false)
			.plugins([{ getName: () => 'seeder', register: () => {}, boot } as any]);
		await panel.start(0);

		expect(boot).not.toHaveBeenCalled();
		expect(warn.mock.calls.flat().join(' ')).toMatch(/No ORM configured: skipping boot\(\) of seeder/);
	});

	it('names what needs the ORM when one is missing', async () => {
		const panel = Panel.make('admin')
			.httpAdapter(new InMemoryHttpAdapter())
			.adminClient(false)
			.resources([AuthorResource])
			.auth({ jwt: { secret: 'a-test-secret-of-enough-length' }, userEntity: Author });

		await expect(panel.start(0)).rejects.toThrow(
			/panel\.orm\(.*\) is required.*resources \(authors\).*auth\(\{ userEntity \}\)/,
		);
	});
});

import { Panel, sessionGuard, tokenGuard, type AuthConfig } from '../src';
import { InMemoryHttpAdapter, MemoryAuthStore, memoryUsers, createTestClient } from '../src/http/testing';
import type { MemoryUser } from '../src/http/testing';

/** A long enough test secret. */
export const SECRET = 'a-test-secret-that-is-long-enough-0123456789';
export const OLD_SECRET = 'an-older-test-secret-long-enough-9876543210';

export const ALICE: MemoryUser = { id: 1, email: 'alice@example.com', name: 'Alice', password: 'alice-password' };
export const BOB: MemoryUser = { id: 2, email: 'bob@example.com', name: 'Bob', password: 'bob-password' };

/**
 * A panel with guards over a MemoryAuthStore and memoryUsers (no database), served by the
 * in-memory HTTP adapter on a real port. `configure` runs before start().
 */
export async function startAuthPanel(
	options: {
		users?: MemoryUser[];
		auth?: Partial<AuthConfig>;
		configure?: (panel: Panel, ctx: { store: MemoryAuthStore }) => void;
		store?: MemoryAuthStore;
	} = {},
) {
	const store = options.store ?? new MemoryAuthStore();
	const admins = memoryUsers(options.users ?? [ALICE, BOB]);
	const panel = Panel.make('admin').httpAdapter(new InMemoryHttpAdapter()).adminClient(false);
	panel.auth({
		secret: SECRET,
		users: { admins },
		guards: { admin: sessionGuard({ users: 'admins' }), api: tokenGuard({ users: 'admins' }) },
		store,
		...options.auth,
	} as AuthConfig);
	options.configure?.(panel, { store });
	await panel.start(0);
	return {
		panel,
		store,
		admins,
		client: () => createTestClient(panel),
		url: (path: string) => `http://127.0.0.1:${panel.getHttpAdapter()!.getPort()}${path}`,
		stop: () => panel.stop(),
	};
}

/** The Set-Cookie lines of a response, by cookie name. */
export function setCookies(headers: Headers): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of headers.getSetCookie()) {
		const name = line.slice(0, line.indexOf('='));
		out[name] = line;
	}
	return out;
}

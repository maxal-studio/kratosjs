import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Panel } from '@maxal_studio/kratosjs';
import { createPanel } from '../src/panel';
import { adminSeedCredentials, seedAdminUser } from '../src/seedAdminUser';

// Boots the API on a free port (no admin client, no views) against the database set in
// vitest.config.ts / .env, signs in as the seeded admin and lists the users.

let panel: Panel;
let api: string;

beforeAll(async () => {
	panel = createPanel().adminClient(false).views(false);
	await panel.start(0);
	await seedAdminUser(panel);
	const port = (panel.getHttpAdapter() as unknown as { getPort(): number }).getPort();
	api = `http://127.0.0.1:${port}${panel.getBasePath()}`;
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

describe('API', () => {
	it('signs in as the seeded admin and lists users', async () => {
		const { email, password } = adminSeedCredentials()!;
		const login = await fetch(`${api}/auth/login`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ provider: 'email', email, password }),
		});
		expect(login.status).toBe(200);

		// The tokens arrive as HTTP-only cookies; send the access token as a Bearer token
		const accessCookie = login.headers.getSetCookie().find(cookie => cookie.startsWith('kratosjs_access_token='));
		const accessToken = decodeURIComponent(accessCookie!.split(';')[0].split('=').slice(1).join('='));

		const list = await fetch(`${api}/users/list`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` },
			body: JSON.stringify({ page: 1, perPage: 10 }),
		});
		expect(list.status).toBe(200);
		const { data } = await list.json();
		expect(data.map((user: { email: string }) => user.email)).toContain(email);
	});
});

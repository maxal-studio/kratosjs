import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Panel } from '@maxal_studio/kratosjs';
import { createTestClient } from '@maxal_studio/kratosjs/testing';
import { createPanel } from '../src/panel';
import { adminSeedCredentials, seedAdminUser } from '../src/seedAdminUser';

// Boots the API on a free port (no admin client, no views) against the database set in
// vitest.config.ts / .env, signs in as the seeded admin and lists the users.
//
// createTestClient keeps the session cookie like a browser and sends the CSRF token
// (X-Kratos-CSRF) on writes. `client.actingAs({ id })` signs in without a password.

let panel: Panel;

beforeAll(async () => {
	panel = createPanel().adminClient(false).views(false);
	await panel.start(0);
	await seedAdminUser(panel);
});

afterAll(async () => {
	await panel.stop();
	await panel.getOrm().close(true);
});

describe('API', () => {
	it('signs in as the seeded admin and lists users', async () => {
		const { email, password } = adminSeedCredentials()!;
		const client = createTestClient(panel);
		const session = await client.login({ email, password }); // POST /auth/login
		expect(session.user?.email).toBe(email);

		const list = await client.post<{ data: Array<{ email: string }> }>('/users/list', { page: 1, perPage: 10 });
		expect(list.status).toBe(200);
		expect(list.body.data.map(user => user.email)).toContain(email);
	});

	it('refuses the API without a session', async () => {
		const list = await createTestClient(panel).post('/users/list', { page: 1, perPage: 10 });
		expect(list.status).toBe(401);
	});
});

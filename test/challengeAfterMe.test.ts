import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestClient } from '../src/http/testing';
import { ALICE, setCookies, startAuthPanel } from './authPanel';

/**
 * 419 on POST /auth/challenge after GET /auth/me mid-challenge (W7 core item 5, seen by E2 in
 * the 2FA plugin's tests). The server keeps the pending sign-in: /auth/me answers 401 with the
 * pre-session (flow) token and leaves the pending cookie alone, and the pending token from the
 * login answer still works. The test client took the 401's flow token as its CSRF token and,
 * on the 419, fetched `csrfToken` again instead of `pendingCsrfToken`, so its challenge answer
 * failed twice. It now keeps the pending sign-in's token for POST /auth/challenge.
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;

beforeAll(async () => {
	ctx = await startAuthPanel({
		configure: panel => {
			panel.registerAuthChallenge({
				type: 'otp',
				isRequired: async () => true,
				verify: async (_user, payload) => (payload as { code?: string })?.code === '123456',
			});
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

describe('a pending sign-in across GET /auth/me', () => {
	it('the server: /auth/me leaves the pending cookie and its token valid', async () => {
		const client = createTestClient(ctx.panel);
		const login = await client.login({ email: ALICE.email, password: ALICE.password });
		const pendingToken = login.csrfToken!;
		const cookies = [...['kratos_flow', 'kratos_admin_session_pending']]
			.map(name => `${name}=${client.cookie(name)}`)
			.join('; ');
		const me = await fetch(ctx.url('/kratosjs/api/auth/me'), { headers: { Cookie: cookies } });
		expect(me.status).toBe(401);
		expect(Object.keys(setCookies(me.headers))).not.toContain('kratos_admin_session_pending');
		const answer = await fetch(ctx.url('/kratosjs/api/auth/challenge'), {
			method: 'POST',
			headers: {
				Cookie: cookies,
				'Content-Type': 'application/json',
				Origin: ctx.url(''),
				'X-Kratos-CSRF': pendingToken,
			},
			body: JSON.stringify({ type: 'otp', payload: { code: '123456' } }),
		});
		expect(answer.status).toBe(200);
		expect(((await answer.json()) as { status: string }).status).toBe('authenticated');
	});

	it('the test client: login() → GET /auth/me → POST /auth/challenge answers 200, not 419', async () => {
		const client = createTestClient(ctx.panel);
		await client.login({ email: ALICE.email, password: ALICE.password });
		expect((await client.get('/auth/me')).status).toBe(401);
		const done = await client.post<{ status: string }>('/auth/challenge', {
			type: 'otp',
			payload: { code: '123456' },
		});
		expect(done.status).toBe(200);
		expect(done.body.status).toBe('authenticated');
		// Signed in: writes use the session's token again
		expect((await client.get('/auth/me')).status).toBe(200);
		expect((await client.post('/auth/logout', {})).status).toBe(200);
	});
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthChallengeProvider } from '../src';
import { createTestClient } from '../src/http/testing';
import { ALICE, startAuthPanel } from './authPanel';

/**
 * A recovery code is a fallback, not a step-up (W7 core item 4; taken as recommended, owner to
 * confirm). A sign-in challenge of a confirm method's factor (the 2FA plugin's `2fa-totp`)
 * stamped that method (`totp`) as freshly confirmed whatever the answer was, so signing in with
 * a recovery code made every `requireFreshAuth({ methods: ['totp'] })` action pass without a
 * TOTP code. A challenge's `verify` may now answer `{ passed, confirms }`: `confirms: 'recovery'`
 * stamps that name instead of the factor's method, `confirms: false` stamps nothing.
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;

const totp: AuthChallengeProvider = {
	type: '2fa-totp',
	isRequired: async () => true,
	verify: async (_user, payload) => {
		const code = (payload as { code?: string })?.code;
		if (code === '123456') return true; // a TOTP code
		if (code === 'RECOVERY-1') return { passed: true, confirms: 'recovery' }; // a recovery code
		if (code === 'QUIET-1') return { passed: true, confirms: false };
		if (code === 'NOPE') return { passed: false };
		// Claims a confirm method it did not check: not stamped
		if (code === 'CLAIM-EMAIL') return { passed: true, confirms: 'emailCode' };
		if (code === 'CLAIM-OWN') return { passed: true, confirms: 'totp' };
		return false;
	},
};

beforeAll(async () => {
	ctx = await startAuthPanel({
		configure: panel => {
			panel.registerAuthChallenge(totp);
			panel.registerConfirmMethod({
				name: 'totp',
				challengeTypes: ['2fa-totp'],
				isAvailable: () => true,
				verify: (_user, payload) => (payload as { code?: string })?.code === '123456',
			});
			panel.registerConfirmMethod({
				name: 'emailCode',
				isAvailable: () => true,
				verify: () => false,
			});
			panel.route(
				'post',
				'/danger-email',
				{ auth: 'required', freshAuth: { within: '5m', methods: ['emailCode'] } },
				(_req, reply) => reply.json({ ok: true }),
			);
			panel.route(
				'post',
				'/danger-totp',
				{ auth: 'required', freshAuth: { within: '5m', methods: ['totp'] } },
				(_req, reply) => reply.json({ ok: true }),
			);
			panel.route('get', '/confirmations', { auth: 'required' }, (req, reply) =>
				reply.json(Object.keys(req.auth!.session!.confirmations ?? {}).sort()),
			);
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

async function signInWith(code: string) {
	const client = createTestClient(ctx.panel);
	const login = await client.login({ email: ALICE.email, password: ALICE.password });
	expect(login.body).toMatchObject({ status: 'challenge', challenge: { type: '2fa-totp' } });
	const res = await client.post<{ status: string }>('/auth/challenge', { type: '2fa-totp', payload: { code } });
	return { client, res };
}

describe('what a passed sign-in challenge stamps as fresh', () => {
	it('a TOTP code stamps totp (unchanged)', async () => {
		const { client, res } = await signInWith('123456');
		expect(res.body.status).toBe('authenticated');
		expect((await client.get('/confirmations', { root: true })).body).toEqual(['password', 'totp']);
		expect((await client.post('/danger-totp', {}, { root: true })).status).toBe(200);
	});

	it('a recovery code signs in but does not count as a fresh totp: the action asks again', async () => {
		const { client, res } = await signInWith('RECOVERY-1');
		expect(res.body.status).toBe('authenticated');
		expect((await client.get('/confirmations', { root: true })).body).toEqual(['password', 'recovery']);
		const danger = await client.post<{ code: string }>('/danger-totp', {}, { root: true });
		expect(danger.status).toBe(403);
		expect(danger.body.code).toBe('fresh_auth_required');
		// A TOTP confirmation then lets it through
		expect((await client.post('/auth/confirm', { method: 'totp', payload: { code: '123456' } })).status).toBe(200);
		expect((await client.post('/danger-totp', {}, { root: true })).status).toBe(200);
	});

	it('confirms: false stamps nothing for the step', async () => {
		const { client, res } = await signInWith('QUIET-1');
		expect(res.body.status).toBe('authenticated');
		expect((await client.get('/confirmations', { root: true })).body).toEqual(['password']);
	});

	it('{ passed: false } is a wrong answer', async () => {
		const { res } = await signInWith('NOPE');
		expect(res.status).toBe(401);
	});

	it('a verdict cannot stamp another confirm method (only its own, or a name that is none)', async () => {
		const claimed = await signInWith('CLAIM-EMAIL');
		expect(claimed.res.body.status).toBe('authenticated');
		expect((await claimed.client.get('/confirmations', { root: true })).body).toEqual(['password']);
		expect((await claimed.client.post('/danger-email', {}, { root: true })).status).toBe(403);
		const own = await signInWith('CLAIM-OWN');
		expect((await own.client.get('/confirmations', { root: true })).body).toEqual(['password', 'totp']);
	});
});

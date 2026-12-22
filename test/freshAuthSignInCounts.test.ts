import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthChallengeProvider } from '../src';
import { createTestClient } from '../src/http/testing';
import { ALICE, startAuthPanel } from './authPanel';

/**
 * Gamnoid (5.0.0, E0 review): a sign-in with a password and a TOTP step stamped both
 * `password` and `totp` as fresh, so every fresh-auth check passed for its whole window after
 * sign-in, and a stolen password plus one observed code could disable 2FA. An app chooses what
 * a sign-in counts as with `auth({ freshAuth: { signInCounts } })`: `true` (default, as in
 * 5.0), `false` (nothing) or a list of methods (`['password']`: a TOTP sign-in step is no
 * step-up).
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>> | undefined;

afterEach(async () => {
	await ctx?.stop();
	ctx = undefined;
});

const totp: AuthChallengeProvider = {
	type: '2fa-totp',
	isRequired: async () => true,
	verify: async (_user, payload) => (payload as { code?: string })?.code === '123456',
};

async function start(signInCounts?: boolean | string[], withTotp = true) {
	ctx = await startAuthPanel({
		auth: signInCounts === undefined ? {} : { freshAuth: { signInCounts } },
		configure: panel => {
			if (withTotp) {
				panel.registerAuthChallenge(totp);
				panel.registerConfirmMethod({
					name: 'totp',
					challengeTypes: ['2fa-totp'],
					isAvailable: () => true,
					verify: (_user, payload) => (payload as { code?: string })?.code === '654321',
				});
			}
			panel.route('post', '/danger', { auth: 'required', freshAuth: { within: '5m' } }, (_req, reply) =>
				reply.json({ ok: true }),
			);
			panel.route(
				'post',
				'/danger-totp',
				{ auth: 'required', freshAuth: { within: '5m', methods: ['totp'] } },
				(_req, reply) => reply.json({ ok: true }),
			);
			panel.route('get', '/confirmations', { auth: 'required' }, (req, reply) =>
				reply.json({
					methods: Object.keys(req.auth!.session!.confirmations ?? {}).sort(),
					stamps: req.auth!.session!.confirmations,
					createdAt: req.auth!.session!.createdAt.getTime(),
				}),
			);
		},
	});
	return ctx;
}

async function signIn(withTotp = true) {
	const client = createTestClient(ctx!.panel);
	await client.login({ email: ALICE.email, password: ALICE.password });
	if (withTotp) {
		const res = await client.post<{ status: string }>('/auth/challenge', {
			type: '2fa-totp',
			payload: { code: '123456' },
		});
		expect(res.body.status).toBe('authenticated');
	}
	return client;
}

describe('auth({ freshAuth: { signInCounts } })', () => {
	it('default: the sign-in method and the challenge factor count (as in 5.0)', async () => {
		await start();
		const client = await signIn();
		expect((await client.get<{ methods: string[] }>('/confirmations', { root: true })).body.methods).toEqual([
			'password',
			'totp',
		]);
		expect((await client.post('/danger-totp', {}, { root: true })).status).toBe(200);
	});

	it('false: a sign-in counts as nothing; POST /auth/confirm makes it fresh', async () => {
		await start(false);
		const client = await signIn();
		expect((await client.get<{ methods: string[] }>('/confirmations', { root: true })).body.methods).toEqual([]);
		const refused = await client.post<{ code: string }>('/danger', {}, { root: true });
		expect(refused.status).toBe(403);
		expect(refused.body.code).toBe('fresh_auth_required');
		expect((await client.post('/danger-totp', {}, { root: true })).status).toBe(403);

		const confirmed = await client.post<{ status: string }>('/auth/confirm', {
			method: 'password',
			payload: { password: ALICE.password },
		});
		expect(confirmed.body.status).toBe('confirmed');
		expect((await client.post('/danger', {}, { root: true })).status).toBe(200);
		expect((await client.post('/danger-totp', {}, { root: true })).status).toBe(403);
	});

	it("['password']: a TOTP sign-in step is no step-up", async () => {
		await start(['password']);
		const client = await signIn();
		expect((await client.get<{ methods: string[] }>('/confirmations', { root: true })).body.methods).toEqual([
			'password',
		]);
		expect((await client.post('/danger', {}, { root: true })).status).toBe(200);
		expect((await client.post('/danger-totp', {}, { root: true })).status).toBe(403);

		await client.post('/auth/confirm', { method: 'totp', payload: { code: '654321' } });
		expect((await client.post('/danger-totp', {}, { root: true })).status).toBe(200);
	});

	it('a confirmation is stamped after the sign-in, even on the same millisecond', async () => {
		await start(undefined, false);
		const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
		try {
			const client = await signIn(false);
			await client.post('/auth/confirm', { method: 'password', payload: { password: ALICE.password } });
			const { stamps, createdAt } = (
				await client.get<{ stamps: Record<string, number>; createdAt: number }>('/confirmations', {
					root: true,
				})
			).body;
			expect(createdAt).toBe(1_800_000_000_000);
			expect(stamps.password).toBeGreaterThan(createdAt);
		} finally {
			clock.mockRestore();
		}
	});

	it('refuses a value that is not true, false or a list of method names', async () => {
		await expect(startAuthPanel({ auth: { freshAuth: { signInCounts: 'password' as never } } })).rejects.toThrow(
			/signInCounts/,
		);
	});
});

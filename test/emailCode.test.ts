import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestClient } from '../src/http/testing';
import { emailCode, password, sessionGuard } from '../src';
import { ALICE, BOB, startAuthPanel } from './authPanel';

/**
 * `emailCode({ send })` (Gamnoid #1): passwordless sign-in with a one-time code mailed to the
 * address. Codes are keyed by an HMAC of the address and consumed atomically; 5 tries per code,
 * cumulative caps per address and per IP that a new code does not reset, send caps, the same
 * answer for known and unknown addresses (the mail goes out after the answer), then the guard's
 * challenges.
 */
const sent: Array<{ to: string; code: string; user: unknown }> = [];
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
let challengeOn = false;

beforeAll(async () => {
	ctx = await startAuthPanel({
		auth: {
			methods: [
				password({ cost: 4 }),
				emailCode({
					send: async message => {
						sent.push({ to: message.to, code: message.code, user: message.user });
					},
					limits: { sendsPerAddress: 6, sendsPerIp: 1000, failuresPerIp: 1000 },
				}),
			],
		},
		configure: panel => {
			panel.registerAuthChallenge({
				type: 'otp',
				isRequired: async user => challengeOn && user.id === '2',
				verify: async (_user, payload) => (payload as { code?: string })?.code === '111111',
			});
			panel.route('get', '/whoami', { auth: 'required' }, (req, reply) => reply.json({ id: req.auth!.user.id }));
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

afterEach(async () => {
	sent.length = 0;
	challengeOn = false;
	vi.restoreAllMocks();
	for (const key of ctx.store.counterKeys()) await ctx.store.counters.reset(key);
});

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

async function requestCode(client = createTestClient(ctx.panel), email = ALICE.email) {
	await client.csrfToken();
	const res = await client.post<{ status: string }>('/auth/email-code', { email });
	await flush();
	return { client, res };
}

describe('emailCode(): passwordless sign-in', () => {
	it('mails a code and signs in with it (Gamnoid #1)', async () => {
		const { client, res } = await requestCode();
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ status: 'sent' });
		expect(sent).toHaveLength(1);
		expect(sent[0].to).toBe(ALICE.email);
		expect(sent[0].code).toMatch(/^\d{6}$/);
		const session = await client.login({ provider: 'emailCode', email: ALICE.email, code: sent[0].code });
		expect(session.body).toMatchObject({ status: 'authenticated', user: { id: '1' } });
		expect((await client.get('/whoami', { root: true })).body).toEqual({ id: '1' });
	});

	it('matches the address case-insensitively (NFKC, lowercased)', async () => {
		const { client } = await requestCode(undefined, '  ALICE@Example.COM ');
		expect(sent).toHaveLength(1);
		const session = await client.login({ provider: 'emailCode', email: 'alice@example.com', code: sent[0].code });
		expect(session.body).toMatchObject({ status: 'authenticated' });
	});

	it('a code works once', async () => {
		const { client } = await requestCode();
		await client.login({ provider: 'emailCode', email: ALICE.email, code: sent[0].code });
		const other = createTestClient(ctx.panel);
		await expect(other.login({ provider: 'emailCode', email: ALICE.email, code: sent[0].code })).rejects.toThrow(
			/401/,
		);
	});

	it('answers an unknown address like a known one, and mails nothing', async () => {
		const known = await requestCode();
		const unknown = await requestCode(undefined, 'nobody@example.com');
		expect(unknown.res.status).toBe(known.res.status);
		expect(unknown.res.body).toEqual(known.res.body);
		expect(sent.map(m => m.to)).toEqual([ALICE.email]);
	});

	it('answers before the mail is sent (a slow mailer does not show who exists)', async () => {
		const slow = await startAuthPanel({
			auth: { methods: [emailCode({ send: () => new Promise(() => undefined) })] },
		});
		try {
			const client = createTestClient(slow.panel);
			await client.csrfToken();
			const res = await Promise.race([
				client.post('/auth/email-code', { email: ALICE.email }),
				new Promise(resolve => setTimeout(() => resolve('timeout'), 2000)),
			]);
			expect(res).not.toBe('timeout');
			expect((res as { status: number }).status).toBe(200);
		} finally {
			await slow.stop();
		}
	});

	it('locks a code after 5 wrong tries, and a new code does not buy new guesses', async () => {
		const { client } = await requestCode();
		const wrong = sent[0].code === '000000' ? '000001' : '000000';
		for (let i = 0; i < 5; i++) {
			const res = await client.post('/auth/login', { provider: 'emailCode', email: ALICE.email, code: wrong });
			expect(res.status).toBe(401);
		}
		// The right code is refused now: the code is locked
		const locked = await client.post<{ code: string }>('/auth/login', {
			provider: 'emailCode',
			email: ALICE.email,
			code: sent[0].code,
		});
		expect(locked.status).toBe(429);
		// A new code keeps the failures of the unexpired one (the store's codes.put rule)
		sent.length = 0;
		await requestCode(client);
		const again = await client.post('/auth/login', {
			provider: 'emailCode',
			email: ALICE.email,
			code: sent[0].code,
		});
		expect(again.status).toBe(429);
	});

	it('caps failed verifications per address per day across codes', async () => {
		const client = createTestClient(ctx.panel);
		let failures = 0;
		// Each code allows 5 tries; the day's cap per address is 10. Codes are refreshed by
		// clearing the code row's failures (an expired code starts over), so only the
		// cumulative counter on store.counters can stop the guesses
		for (let round = 0; round < 3; round++) {
			sent.length = 0;
			ctx.store.clearCodes();
			await requestCode(client);
			for (let i = 0; i < 5; i++) {
				const res = await client.post('/auth/login', {
					provider: 'emailCode',
					email: ALICE.email,
					code: 'x1x1x1',
				});
				if (res.status === 401) failures++;
			}
		}
		expect(failures).toBe(10);
		sent.length = 0;
		ctx.store.clearCodes();
		await requestCode(client);
		const right = await client.post<{ code: string }>('/auth/login', {
			provider: 'emailCode',
			email: ALICE.email,
			code: sent[0].code,
		});
		expect(right.status).toBe(429);
		expect(right.body.code).toBe('too_many_attempts');
	});

	it('caps the codes sent per address', async () => {
		const client = createTestClient(ctx.panel);
		await client.csrfToken();
		const statuses: number[] = [];
		for (let i = 0; i < 7; i++) statuses.push((await client.post('/auth/email-code', { email: BOB.email })).status);
		expect(statuses.slice(0, 6)).toEqual([200, 200, 200, 200, 200, 200]);
		expect(statuses[6]).toBe(429);
	});

	it('needs the pre-session CSRF token and a same-site Origin (login CSRF)', async () => {
		const client = createTestClient(ctx.panel);
		expect((await client.post('/auth/email-code', { email: ALICE.email }, { csrf: false })).status).toBe(419);
		await client.csrfToken();
		expect((await client.post('/auth/email-code', { email: ALICE.email }, { origin: false })).status).toBe(403);
	});

	it('runs the guard challenges after the code, and /auth/csrf keeps the pending token for a reload', async () => {
		challengeOn = true;
		const { client } = await requestCode(undefined, BOB.email);
		const session = await client.login({ provider: 'emailCode', email: BOB.email, code: sent[0].code });
		expect(session.body).toMatchObject({ status: 'challenge', challenge: { type: 'otp' } });
		expect((await client.get('/whoami', { root: true })).status).toBe(401);
		// A reload: the page asks /auth/csrf for the pending sign-in's token
		const csrf = await client.get<{ pendingCsrfToken?: string; pendingChallenge?: { type: string } }>('/auth/csrf');
		expect(csrf.body.pendingCsrfToken).toBe(session.csrfToken);
		expect(csrf.body.pendingChallenge).toEqual({ type: 'otp' });
		const done = await client.post<{ status: string }>(
			'/auth/challenge',
			{ type: 'otp', payload: { code: '111111' } },
			{ headers: { 'X-Kratos-CSRF': csrf.body.pendingCsrfToken! } },
		);
		expect(done.body.status).toBe('authenticated');
	});

	it('is listed by /auth/providers as an email-code button', async () => {
		const res = await createTestClient(ctx.panel).get<{ providers: Array<{ name: string; type: string }> }>(
			'/auth/providers',
		);
		expect(res.body.providers.find(p => p.name === 'emailCode')).toMatchObject({
			type: 'email_code',
			fields: ['email', 'code'],
		});
	});

	it('creates an unknown address only through onNewUser, once its code is right', async () => {
		const created: string[] = [];
		const mails: string[] = [];
		let signup: Awaited<ReturnType<typeof startAuthPanel>> | undefined;
		signup = await startAuthPanel({
			auth: {
				guards: { admin: sessionGuard({ users: 'admins' }) },
				methods: [
					emailCode({
						send: async m => void mails.push(m.code),
						onNewUser: async email => {
							created.push(email);
							signup!.admins.add({ id: 9, email });
							return signup!.admins.get(9);
						},
					}),
				],
			},
		});
		try {
			const client = createTestClient(signup.panel);
			await client.csrfToken();
			await client.post('/auth/email-code', { email: 'new@example.com' });
			await flush();
			expect(mails).toHaveLength(1);
			expect(created).toEqual([]);
			const session = await client.login({ provider: 'emailCode', email: 'new@example.com', code: mails[0] });
			expect(session.body).toMatchObject({ status: 'authenticated', user: { id: '9' } });
			expect(created).toEqual(['new@example.com']);
		} finally {
			await signup.stop();
		}
	});

	it('stores only keyed hashes of the address and the code', async () => {
		await requestCode();
		const rows = ctx.store.codeRows();
		expect(rows.length).toBeGreaterThan(0);
		for (const row of rows) {
			expect(row.keyHash).not.toContain('alice');
			expect(row.codeHash).not.toContain(sent[0].code);
		}
	});
});

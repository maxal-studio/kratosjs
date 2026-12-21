import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestClient } from '../src/http/testing';
import { password, passwordReset, type PasswordResetMessage } from '../src';
import { ALICE, BOB, startAuthPanel } from './authPanel';

/**
 * `passwordReset({ send })` (plan section 3, H7): a single-use token mailed to the address
 * (ttl at most 30 minutes), the same answer for unknown addresses, every session and token
 * revoked on success, no sign-in (2FA still runs at the next sign-in), the account notified.
 * Email change: confirmed on the new address, the old one notified.
 */
const mails: PasswordResetMessage[] = [];
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;

beforeAll(async () => {
	ctx = await startAuthPanel({
		auth: {
			methods: [password({ cost: 4 }), passwordReset({ cost: 4, send: async m => void mails.push(m) })],
			freshAuth: { within: '5m' },
		},
		configure: panel => {
			panel.route('get', '/whoami', { auth: 'required' }, (req, reply) =>
				reply.json({ id: req.auth!.user.id, email: req.auth!.user.email }),
			);
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

afterEach(async () => {
	mails.length = 0;
	for (const key of ctx.store.counterKeys()) await ctx.store.counters.reset(key);
	ctx.admins.update(1, { email: ALICE.email, password: ALICE.password });
});

const flush = () => new Promise(resolve => setTimeout(resolve, 20));

async function requestReset(email = ALICE.email) {
	const client = createTestClient(ctx.panel);
	await client.csrfToken();
	const res = await client.post('/auth/password-reset', { email });
	await flush();
	return { client, res };
}

const tokenOf = (kind: PasswordResetMessage['kind']) => {
	const mail = mails.find(m => m.kind === kind) as { token?: string } | undefined;
	return mail?.token ?? '';
};

describe('passwordReset()', () => {
	it('mails a single-use token, sets the new password, signs nobody in and revokes every session and token', async () => {
		const signedIn = createTestClient(ctx.panel);
		await signedIn.login({ email: ALICE.email, password: ALICE.password });
		const token = await ctx.panel
			.auth()
			.tokens.create({ guard: 'api', user: { id: 1 }, name: 't', expiresIn: '1d' });

		const { client, res } = await requestReset();
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ status: 'sent' });
		const mail = mails.find(m => m.kind === 'password_reset');
		expect(mail).toMatchObject({ kind: 'password_reset', to: ALICE.email });
		const confirm = await client.post('/auth/password-reset/confirm', {
			email: ALICE.email,
			token: tokenOf('password_reset'),
			password: 'a-brand-new-password',
		});
		expect(confirm.status).toBe(200);
		expect(confirm.body).toEqual({ status: 'reset' });
		// No session from the reset itself
		expect(client.cookie('kratos_admin_session')).toBeUndefined();
		// Every session and token of the user ended
		expect((await signedIn.get('/whoami', { root: true })).status).toBe(401);
		expect((await createTestClient(ctx.panel).withToken(token.plainText).get('/meta')).status).toBe(401);
		expect(await ctx.store.tokens.find(token.id)).toBeNull();
		// The account is told, and the new password works (the old one does not)
		await flush();
		expect(mails.some(m => m.kind === 'password_changed' && m.to === ALICE.email)).toBe(true);
		await expect(
			createTestClient(ctx.panel).login({ email: ALICE.email, password: ALICE.password }),
		).rejects.toThrow(/401/);
		await createTestClient(ctx.panel).login({ email: ALICE.email, password: 'a-brand-new-password' });
		// The token was used up
		const again = await client.post('/auth/password-reset/confirm', {
			email: ALICE.email,
			token: tokenOf('password_reset'),
			password: 'yet-another-password',
		});
		expect(again.status).toBe(400);
	});

	it('answers an unknown address like a known one and mails nothing', async () => {
		const known = await requestReset();
		const unknown = await requestReset('nobody@example.com');
		expect(unknown.res.status).toBe(known.res.status);
		expect(unknown.res.body).toEqual(known.res.body);
		expect(mails.map(m => m.to)).toEqual([ALICE.email]);
	});

	it('refuses a wrong token, and a token for another address', async () => {
		const { client } = await requestReset();
		const wrong = await client.post<{ code: string }>('/auth/password-reset/confirm', {
			email: ALICE.email,
			token: 'x'.repeat(40),
			password: 'a-brand-new-password',
		});
		expect(wrong.status).toBe(400);
		expect(wrong.body.code).toBe('invalid_reset_token');
		const other = await client.post('/auth/password-reset/confirm', {
			email: BOB.email,
			token: tokenOf('password_reset'),
			password: 'a-brand-new-password',
		});
		expect(other.status).toBe(400);
	});

	it('a reset token stops working once the password changed another way (bound to the hash)', async () => {
		const { client } = await requestReset();
		const token = tokenOf('password_reset');
		expect(token).not.toBe('');
		// The user changes the password (a profile page, an admin) before the link is used
		ctx.admins.update(1, { password: 'changed-elsewhere-password' });
		const res = await client.post<{ code: string }>('/auth/password-reset/confirm', {
			email: ALICE.email,
			token,
			password: 'an-attacker-password',
		});
		expect(res.status).toBe(400);
		expect(res.body.code).toBe('invalid_reset_token');
		await createTestClient(ctx.panel).login({ email: ALICE.email, password: 'changed-elsewhere-password' });
	});

	it('refuses addresses with mail-header characters (<>, commas, quotes)', async () => {
		for (const email of ['<alice@example.com>', 'alice@example.com,', '"alice"@example.com', 'a;b@example.com']) {
			const { res } = await requestReset(email);
			expect({ email, status: res.status, code: (res.body as { code?: string }).code }).toEqual({
				email,
				status: 400,
				code: 'email_invalid',
			});
		}
		expect(mails).toEqual([]);
	});

	it('refuses a password over 72 bytes or shorter than 8 characters', async () => {
		const { client } = await requestReset();
		for (const value of ['short', 'é'.repeat(40)]) {
			const res = await client.post('/auth/password-reset/confirm', {
				email: ALICE.email,
				token: tokenOf('password_reset'),
				password: value,
			});
			expect(res.status).toBe(400);
		}
	});

	it('refuses a ttl over 30 minutes', () => {
		expect(() => passwordReset({ send: async () => undefined, ttl: '31m' })).toThrow(/30 minutes/);
	});

	it('emits password_reset_requested and password_reset_completed with ids only', async () => {
		const events: Array<[string, unknown]> = [];
		const offs = [
			ctx.panel.auth().on('password_reset_requested', e => void events.push(['requested', e])),
			ctx.panel.auth().on('password_reset_completed', e => void events.push(['completed', e])),
		];
		const { client } = await requestReset();
		await client.post('/auth/password-reset/confirm', {
			email: ALICE.email,
			token: tokenOf('password_reset'),
			password: 'a-brand-new-password',
		});
		offs.forEach(off => off());
		expect(events.map(([name]) => name)).toEqual(['requested', 'completed']);
		expect(events[1][1]).toMatchObject({ guard: 'admin', userSource: 'admins', userId: '1' });
		expect(JSON.stringify(events)).not.toContain(tokenOf('password_reset'));
	});

	it('changes the email after a code sent to the new address, telling the old one', async () => {
		const client = createTestClient(ctx.panel);
		await client.login({ email: ALICE.email, password: ALICE.password });
		const res = await client.post('/auth/email-change', { email: 'alice.new@example.com' });
		expect(res.status).toBe(200);
		await flush();
		const mail = mails.find(m => m.kind === 'email_change');
		expect(mail?.to).toBe('alice.new@example.com');
		// Not changed yet
		expect((await client.get<{ email: string }>('/whoami', { root: true })).body.email).toBe(ALICE.email);
		const done = await client.post('/auth/email-change/confirm', {
			email: 'alice.new@example.com',
			token: tokenOf('email_change'),
		});
		expect(done.status).toBe(200);
		expect((await client.get<{ email: string }>('/whoami', { root: true })).body.email).toBe(
			'alice.new@example.com',
		);
		await flush();
		expect(mails.find(m => m.kind === 'email_changed')).toMatchObject({
			to: ALICE.email,
			newEmail: 'alice.new@example.com',
		});
	});

	it('needs fresh authentication to start an email change', async () => {
		const client = createTestClient(ctx.panel);
		await client.actingAs({ id: 1 });
		const res = await client.post<{ code: string }>('/auth/email-change', { email: 'alice.new@example.com' });
		expect(res.status).toBe(403);
		expect(res.body.code).toBe('fresh_auth_required');
	});

	it('refuses an email change to an address another user has', async () => {
		const client = createTestClient(ctx.panel);
		await client.login({ email: ALICE.email, password: ALICE.password });
		await client.post('/auth/email-change', { email: BOB.email });
		await flush();
		expect(mails.find(m => m.kind === 'email_change')).toBeUndefined();
	});
});

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestClient, type TestClient } from '../src/http/testing';
import { oauth, password } from '../src';
import { ALICE, BOB, startAuthPanel } from './authPanel';
import { ENDPOINTS, stubProvider, type StubProvider } from './oauthStub';

/**
 * Linking an identity to an existing account is its own flow (plan section 3, C1): `POST
 * /auth/identities/:provider/link` needs the session, its CSRF token and fresh auth; the flow
 * row keeps the initiating session; the callback refuses a link whose flow is not this browser's
 * or whose session changed, and a sign-in callback never links because a session exists
 * (link-CSRF account takeover).
 */
let stub: StubProvider;
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
const notices: Array<{ kind: string; provider: string; userId: string }> = [];

beforeAll(async () => {
	stub = stubProvider();
	ctx = await startAuthPanel({
		auth: {
			methods: [
				password({ cost: 4 }),
				oauth.google({
					clientId: 'client-id',
					clientSecret: 'client-secret',
					endpoints: ENDPOINTS,
					fetch: stub.fetch,
					notify: async n => void notices.push({ kind: n.kind, provider: n.provider, userId: n.user.id }),
				}),
			],
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

afterEach(async () => {
	notices.length = 0;
	stub.idClaims = stubProvider().idClaims;
	for (const id of ['1', '2']) await ctx.store.identities.deleteForUser('admins', id);
	for (const key of ctx.store.counterKeys()) await ctx.store.counters.reset(key);
});

const signedIn = async (email = ALICE.email, pass = ALICE.password) => {
	const client = createTestClient(ctx.panel);
	await client.login({ email, password: pass });
	return client;
};

async function startLink(client: TestClient) {
	return client.post<{ url: string; code?: string }>('/auth/identities/google/link', { redirect: '/admin/profile' });
}

const callback = (client: TestClient, code: string, state: string) =>
	client.get('/auth/oauth/google/callback', { query: { code, state } });
const errorOf = (res: { headers: Headers }) =>
	new URL(res.headers.get('location') ?? '', 'http://x').searchParams.get('kratos_auth_error');

describe('linking an identity (its own flow)', () => {
	it('needs fresh auth, then links the subject to the signed-in user and notifies them', async () => {
		const stale = createTestClient(ctx.panel);
		await stale.actingAs({ id: 1 });
		const refused = await startLink(stale);
		expect(refused.status).toBe(403);
		expect(refused.body.code).toBe('fresh_auth_required');

		const events: unknown[] = [];
		const off = ctx.panel.auth().on('identity_linked', e => void events.push(e));
		const client = await signedIn();
		const started = await startLink(client);
		expect(started.status).toBe(200);
		const { code, state } = stub.approve(started.body.url);
		const res = await callback(client, code, state);
		off();
		expect(res.status).toBe(302);
		expect(errorOf(res)).toBeNull();
		expect(new URL(res.headers.get('location')!, 'http://x').searchParams.get('kratos_auth')).toBe('linked');
		expect(await ctx.store.identities.find('admins', 'google', 'google-sub-1')).toMatchObject({ userId: '1' });
		expect(events).toEqual([
			{ guard: 'admin', userSource: 'admins', userId: '1', provider: 'google', ip: expect.anything() },
		]);
		expect(notices).toEqual([{ kind: 'identity_linked', provider: 'google', userId: '1' }]);
		const list = await client.get<{ identities: Array<{ provider: string }> }>('/auth/identities');
		expect(list.body.identities.map(i => i.provider)).toEqual(['google']);
	});

	it('needs the session CSRF token to start a link', async () => {
		const client = await signedIn();
		expect((await client.post('/auth/identities/google/link', {}, { csrf: false })).status).toBe(419);
	});

	it("refuses another browser's link callback (link-CSRF)", async () => {
		// The attacker starts a link to their own account and lures the victim to the callback
		const attacker = await signedIn(BOB.email, BOB.password);
		const started = await startLink(attacker);
		const { code, state } = stub.approve(started.body.url);
		const victim = await signedIn();
		const res = await callback(victim, code, state);
		expect(errorOf(res)).toBe('invalid_state');
		expect(await ctx.store.identities.find('admins', 'google', 'google-sub-1')).toBeNull();
	});

	it('refuses a link whose flow session differs from the current cookie', async () => {
		const client = await signedIn();
		const started = await startLink(client);
		const { code, state } = stub.approve(started.body.url);
		// The browser signs in as someone else meanwhile (the flow cookie stays)
		await client.login({ email: BOB.email, password: BOB.password });
		const res = await callback(client, code, state);
		expect(errorOf(res)).toBe('link_session_mismatch');
		expect(await ctx.store.identities.find('admins', 'google', 'google-sub-1')).toBeNull();
	});

	it('a sign-in callback never links to the session that happens to exist', async () => {
		const client = await signedIn();
		await client.csrfToken();
		const started = await client.post<{ url: string }>('/auth/oauth/google/start', { redirect: '/admin' });
		const { code, state } = stub.approve(started.body.url);
		const res = await callback(client, code, state);
		expect(errorOf(res)).toBe('identity_not_linked');
		expect(await ctx.store.identities.find('admins', 'google', 'google-sub-1')).toBeNull();
	});

	it("refuses a subject that is another user's identity", async () => {
		await ctx.store.identities.create({
			userSource: 'admins',
			provider: 'google',
			subject: 'google-sub-1',
			userId: '2',
			emailAtLink: null,
			createdAt: new Date(),
		});
		const client = await signedIn();
		const started = await startLink(client);
		const { code, state } = stub.approve(started.body.url);
		expect(errorOf(await callback(client, code, state))).toBe('identity_in_use');
	});

	it('unlinks with fresh auth, emitting identity_unlinked', async () => {
		await ctx.store.identities.create({
			userSource: 'admins',
			provider: 'google',
			subject: 'google-sub-1',
			userId: '1',
			emailAtLink: null,
			createdAt: new Date(),
		});
		const stale = createTestClient(ctx.panel);
		await stale.actingAs({ id: 1 });
		expect((await stale.post('/auth/identities/google/unlink', {})).status).toBe(403);
		const events: unknown[] = [];
		const off = ctx.panel.auth().on('identity_unlinked', e => void events.push(e));
		const client = await signedIn();
		const res = await client.post('/auth/identities/google/unlink', {});
		off();
		expect(res.status).toBe(200);
		expect(await ctx.store.identities.find('admins', 'google', 'google-sub-1')).toBeNull();
		expect(events).toHaveLength(1);
		expect(notices).toEqual([{ kind: 'identity_unlinked', provider: 'google', userId: '1' }]);
	});

	it('refuses to unlink the last way a user can sign in (last_sign_in_method)', async () => {
		// Carol signs in with Google only: no password, no other provider, no email codes
		ctx.admins.add({ id: 3, email: 'carol@example.com', name: 'Carol' });
		await ctx.store.identities.create({
			userSource: 'admins',
			provider: 'google',
			subject: 'google-sub-1',
			userId: '3',
			emailAtLink: null,
			createdAt: new Date(),
		});
		try {
			const client = createTestClient(ctx.panel);
			await client.csrfToken();
			const started = await client.post<{ url: string }>('/auth/oauth/google/start', { redirect: '/admin' });
			const { code, state } = stub.approve(started.body.url);
			expect(errorOf(await callback(client, code, state))).toBeNull();
			// Fresh (just signed in with Google), but it is the only way back in
			const refused = await client.post<{ code: string }>('/auth/identities/google/unlink', {});
			expect(refused.status).toBe(409);
			expect(refused.body.code).toBe('last_sign_in_method');
			expect(await ctx.store.identities.find('admins', 'google', 'google-sub-1')).toMatchObject({ userId: '3' });
			// With a password set, the identity may go
			ctx.admins.update(3, { password: 'carol-password' });
			expect((await client.post('/auth/identities/google/unlink', {})).status).toBe(200);
			expect(await ctx.store.identities.find('admins', 'google', 'google-sub-1')).toBeNull();
		} finally {
			await ctx.store.identities.deleteForUser('admins', '3');
			ctx.admins.remove(3);
		}
	});

	it('forgetUser removes sessions, tokens and identities in one store call', async () => {
		await ctx.store.identities.create({
			userSource: 'admins',
			provider: 'google',
			subject: 'google-sub-9',
			userId: '2',
			emailAtLink: null,
			createdAt: new Date(),
		});
		const bob = await signedIn(BOB.email, BOB.password);
		await ctx.panel.auth().tokens.create({ guard: 'api', user: { id: 2 }, name: 't', expiresIn: '1d' });
		const calls: string[] = [];
		const store = ctx.store as any;
		const original = store.deleteUser.bind(store);
		store.deleteUser = async (...args: [string, string]) => {
			calls.push(args.join(':'));
			return original(...args);
		};
		const sessions = store.sessions.deleteForUser;
		store.sessions.deleteForUser = async () => {
			throw new Error('forgetUser must not delete one table at a time');
		};
		try {
			await ctx.panel.auth().forgetUser({ id: 2 });
		} finally {
			store.deleteUser = original;
			store.sessions.deleteForUser = sessions;
		}
		expect(calls).toEqual(['admins:2']);
		expect((await bob.get('/auth/me')).status).toBe(401);
		expect(await ctx.store.tokens.listForUser('admins', '2')).toEqual([]);
		expect(await ctx.store.identities.listForUser('admins', '2')).toEqual([]);
	});
});

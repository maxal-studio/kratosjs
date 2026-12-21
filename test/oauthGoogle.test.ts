import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestClient, memoryUsers, type TestClient } from '../src/http/testing';
import { oauth, password, sessionGuard, tokenGuard } from '../src';
import { ALICE, BOB, startAuthPanel } from './authPanel';
import { ENDPOINTS, GOOGLE_ISSUER, makeKey, stubProvider, type StubProvider } from './oauthStub';

/**
 * `oauth.google()` (Gamnoid #3, #16): OIDC with PKCE S256, state and nonce kept server-side in
 * a flow row, the ID token pinned to RS256 with its key from the JWKS by `kid`, iss/aud/azp/
 * exp/iat/nonce/email_verified checked, RFC 9207 `iss`, identities by `sub`, linking by
 * verified email only when asked and never for privileged users, errors as redirects.
 */
let stub: StubProvider;
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
const players = memoryUsers([{ id: 1, email: 'player@example.com', name: 'Player' }]);
const created: Array<{ subject: string; email: string | null }> = [];
let twoFactorFor = new Set<string>();

beforeAll(async () => {
	stub = stubProvider();
	ctx = await startAuthPanel({
		auth: {
			users: { admins: memoryUsers([ALICE, BOB]), players },
			guards: {
				admin: sessionGuard({ users: 'admins' }),
				web: sessionGuard({ users: 'players' }),
				api: tokenGuard({ users: 'admins' }),
			},
			methods: [
				password({ cost: 4 }),
				oauth.google({
					clientId: 'client-id',
					clientSecret: 'client-secret',
					endpoints: ENDPOINTS,
					fetch: stub.fetch,
					link: 'verifiedEmail',
					onNewIdentity: async profile => {
						created.push({ subject: profile.subject, email: profile.email });
						return null;
					},
				}),
			],
			oauthRedirectOrigins: ['https://app.example'],
		},
		configure: panel => {
			panel.registerAuthChallenge({
				type: 'otp',
				isRequired: user => twoFactorFor.has(`${user.email}`),
				verify: (_u, payload) => (payload as { code?: string })?.code === '111111',
			});
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

afterEach(async () => {
	vi.restoreAllMocks();
	created.length = 0;
	twoFactorFor = new Set();
	stub.idSign = {};
	stub.idClaims = stubProvider().idClaims;
	for (const source of ['admins', 'players']) {
		for (const id of ['1', '2']) await ctx.store.identities.deleteForUser(source, id);
	}
});

async function start(client: TestClient, body: Record<string, unknown> = {}) {
	await client.csrfToken();
	return client.post<{ url: string; code?: string }>('/auth/oauth/google/start', { redirect: '/admin', ...body });
}

/** Start, approve at the stub provider and come back to the callback. */
async function roundTrip(client: TestClient, body: Record<string, unknown> = {}, extra: Record<string, string> = {}) {
	const started = await start(client, body);
	expect(started.status).toBe(200);
	const { code, state } = stub.approve(started.body.url);
	const res = await client.get('/auth/oauth/google/callback', { query: { code, state, ...extra } });
	return { started, res, location: new URL(res.headers.get('location') ?? '', 'http://localhost') };
}

const link = async (userSource: string, userId: string, subject = 'google-sub-1') => {
	if (await ctx.store.identities.find(userSource, 'google', subject)) return;
	await ctx.store.identities.create({
		userSource,
		provider: 'google',
		subject,
		userId,
		emailAtLink: null,
		createdAt: new Date(),
	});
};

describe('oauth.google(): the flow', () => {
	it('starts with PKCE S256, state and nonce; the verifier stays in a flow row (minutes)', async () => {
		const client = createTestClient(ctx.panel);
		const started = await start(client);
		const url = new URL(started.body.url);
		expect(`${url.origin}${url.pathname}`).toBe(ENDPOINTS.authorize);
		const params = url.searchParams;
		expect(params.get('response_type')).toBe('code');
		expect(params.get('client_id')).toBe('client-id');
		expect(params.get('code_challenge_method')).toBe('S256');
		expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(params.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(params.get('nonce')).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(params.get('scope')).toBe('openid email profile');
		expect(params.get('redirect_uri')).toMatch(/\/kratosjs\/api\/auth\/oauth\/google\/callback$/);
		expect(client.cookie('kratos_oauth_flow')).toBeDefined();
		const flows = ctx.store.sessionRows().filter(row => row.stage === 'flow');
		const flow = flows.find(row => row.data.state === params.get('state'));
		expect(flow?.userId).toBeNull();
		expect(typeof flow?.data.verifier).toBe('string');
		expect(flow!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60_000);
	});

	it('needs the login CSRF token to start', async () => {
		const client = createTestClient(ctx.panel);
		const res = await client.post('/auth/oauth/google/start', { redirect: '/admin' }, { csrf: false });
		expect(res.status).toBe(419);
	});

	it('signs in a linked subject and redirects to the target (Gamnoid #3)', async () => {
		await link('admins', '1');
		const client = createTestClient(ctx.panel);
		const { res, location, started } = await roundTrip(client);
		expect(res.status).toBe(302);
		expect(location.pathname).toBe('/admin');
		expect(location.searchParams.get('kratos_auth_error')).toBeNull();
		expect(stub.lastTokenRequest?.code_verifier).toMatch(/^[A-Za-z0-9_-]{43,}$/);
		const me = await client.get<{ user: { id: string } }>('/auth/me');
		expect(me.body.user.id).toBe('1');
		// The flow row is gone
		const state = new URL(started.body.url).searchParams.get('state');
		expect(ctx.store.sessionRows().some(row => row.stage === 'flow' && row.data.state === state)).toBe(false);
	});

	it('an unknown subject is not linked by email on the panel guard; onNewIdentity decides', async () => {
		const client = createTestClient(ctx.panel);
		stub.idClaims = ({ nonce, clientId }) => ({ ...base(nonce, clientId), email: ALICE.email });
		const { location } = await roundTrip(client);
		expect(location.searchParams.get('kratos_auth_error')).toBe('identity_not_linked');
		expect(created).toEqual([{ subject: 'google-sub-1', email: ALICE.email }]);
		expect(await ctx.store.identities.find('admins', 'google', 'google-sub-1')).toBeNull();
		expect((await client.get('/auth/me')).status).toBe(401);
	});

	it("link: 'verifiedEmail' links a verified address on a players guard", async () => {
		const client = createTestClient(ctx.panel);
		// A Workspace account of the address's own domain: Google is the authority for it
		stub.idClaims = ({ nonce, clientId }) => ({ ...base(nonce, clientId), hd: 'example.com' });
		const { location } = await roundTrip(client, { guard: 'web' });
		expect(location.searchParams.get('kratos_auth_error')).toBeNull();
		const identity = await ctx.store.identities.find('players', 'google', 'google-sub-1');
		expect(identity).toMatchObject({ userId: '1', emailAtLink: 'player@example.com' });
		expect((await client.get<{ user: { id: string } }>('/auth/me', { query: { guard: 'web' } })).body.user.id).toBe(
			'1',
		);
	});

	it('links by email only an address Google is the authority for (gmail.com, or the hd domain)', async () => {
		// A Google account made with an address of another domain (email_verified is true, but
		// Google only checked it once): whoever had that mailbox then may not have it now
		const client = createTestClient(ctx.panel);
		const { location } = await roundTrip(client, { guard: 'web' });
		expect(location.searchParams.get('kratos_auth_error')).toBe('identity_not_linked');
		expect(await ctx.store.identities.find('players', 'google', 'google-sub-1')).toBeNull();
		// A Workspace account of another domain than the address's: not linked either
		stub.idClaims = ({ nonce, clientId }) => ({ ...base(nonce, clientId), hd: 'other.example' });
		const other = await roundTrip(createTestClient(ctx.panel), { guard: 'web' });
		expect(other.location.searchParams.get('kratos_auth_error')).toBe('identity_not_linked');
		expect(created.map(c => c.email)).toEqual(['player@example.com', 'player@example.com']);
	});

	it('never links an unverified address', async () => {
		const client = createTestClient(ctx.panel);
		stub.idClaims = ({ nonce, clientId }) => ({ ...base(nonce, clientId), email_verified: false });
		const { location } = await roundTrip(client, { guard: 'web' });
		expect(location.searchParams.get('kratos_auth_error')).toBe('identity_not_linked');
		expect(await ctx.store.identities.find('players', 'google', 'google-sub-1')).toBeNull();
	});

	it('never links by email a user with two-factor (privileged) unless allowPrivileged', async () => {
		twoFactorFor = new Set(['player@example.com']);
		stub.idClaims = ({ nonce, clientId }) => ({ ...base(nonce, clientId), hd: 'example.com' });
		const client = createTestClient(ctx.panel);
		const { location } = await roundTrip(client, { guard: 'web' });
		expect(location.searchParams.get('kratos_auth_error')).toBe('link_refused');
		expect(await ctx.store.identities.find('players', 'google', 'google-sub-1')).toBeNull();
	});

	it('runs the guard challenges after the provider: a pending sign-in, ?kratos_auth=challenge', async () => {
		twoFactorFor = new Set([ALICE.email]);
		await link('admins', '1');
		const client = createTestClient(ctx.panel);
		const { location } = await roundTrip(client);
		expect(location.searchParams.get('kratos_auth')).toBe('challenge');
		expect((await client.get('/auth/me')).status).toBe(401);
		const csrf = await client.get<{ pendingCsrfToken: string; pendingChallenge: { type: string } }>('/auth/csrf');
		expect(csrf.body.pendingChallenge).toEqual({ type: 'otp' });
		const done = await client.post<{ status: string }>(
			'/auth/challenge',
			{ type: 'otp', payload: { code: '111111' } },
			{ headers: { 'X-Kratos-CSRF': csrf.body.pendingCsrfToken } },
		);
		expect(done.body.status).toBe('authenticated');
	});
});

const base = (nonce: string, clientId: string) => ({
	iss: GOOGLE_ISSUER,
	aud: clientId,
	sub: 'google-sub-1',
	email: 'player@example.com',
	email_verified: true,
	nonce,
	iat: Math.floor(Date.now() / 1000),
	exp: Math.floor(Date.now() / 1000) + 3600,
});

describe('oauth.google(): ID token checks', () => {
	const refusedWith = async (claims: (nonce: string, clientId: string) => Record<string, unknown>) => {
		await link('admins', '1');
		stub.idClaims = ({ nonce, clientId }) => claims(nonce, clientId);
		const client = createTestClient(ctx.panel);
		const { location } = await roundTrip(client);
		expect((await client.get('/auth/me')).status).toBe(401);
		return location.searchParams.get('kratos_auth_error');
	};

	it('accepts the plain issuer form too', async () => {
		await link('admins', '1');
		stub.idClaims = ({ nonce, clientId }) => ({ ...base(nonce, clientId), iss: 'accounts.google.com' });
		const client = createTestClient(ctx.panel);
		const { location } = await roundTrip(client);
		expect(location.searchParams.get('kratos_auth_error')).toBeNull();
		expect((await client.get('/auth/me')).status).toBe(200);
	});

	it('refuses a wrong issuer, audience, azp, expiry, issue time or nonce', async () => {
		expect(await refusedWith((n, c) => ({ ...base(n, c), iss: 'https://evil.example' }))).toBe('invalid_id_token');
		expect(await refusedWith((n, _c) => ({ ...base(n, 'other-client'), aud: 'other-client' }))).toBe(
			'invalid_id_token',
		);
		expect(await refusedWith((n, c) => ({ ...base(n, c), aud: [c, 'other'] }))).toBe('invalid_id_token');
		expect(await refusedWith((n, c) => ({ ...base(n, c), aud: [c, 'other'], azp: 'other' }))).toBe(
			'invalid_id_token',
		);
		const now = Math.floor(Date.now() / 1000);
		expect(await refusedWith((n, c) => ({ ...base(n, c), exp: now - 120 }))).toBe('invalid_id_token');
		expect(await refusedWith((n, c) => ({ ...base(n, c), iat: now + 600 }))).toBe('invalid_id_token');
		expect(await refusedWith((_n, c) => ({ ...base('another-nonce', c) }))).toBe('invalid_id_token');
	});

	it('accepts several audiences when azp is the client id', async () => {
		await link('admins', '1');
		stub.idClaims = ({ nonce, clientId }) => ({
			...base(nonce, clientId),
			aud: [clientId, 'other'],
			azp: clientId,
		});
		const client = createTestClient(ctx.panel);
		const { location } = await roundTrip(client);
		expect(location.searchParams.get('kratos_auth_error')).toBeNull();
	});

	it("is pinned to RS256: 'none' and HS256 are refused", async () => {
		await link('admins', '1');
		for (const alg of ['none', 'HS256'] as const) {
			stub.idSign = { alg };
			const client = createTestClient(ctx.panel);
			const { location } = await roundTrip(client);
			expect(location.searchParams.get('kratos_auth_error')).toBe('invalid_id_token');
		}
	});

	it('refetches the JWKS for an unknown kid, at most once a minute, and honours Cache-Control', async () => {
		await link('admins', '1');
		const jwksCalls = () => stub.calls.filter(url => url === ENDPOINTS.jwks).length;
		// Warm the cache
		await roundTrip(createTestClient(ctx.panel));
		const warm = jwksCalls();
		await roundTrip(createTestClient(ctx.panel));
		expect(jwksCalls()).toBe(warm); // max-age=3600: no refetch
		// A new key appears at the provider: an unknown kid refetches once
		const rotated = makeKey('key-2');
		stub.keys.push(rotated);
		stub.idSign = { key: rotated, kid: 'key-2' };
		const ok = await roundTrip(createTestClient(ctx.panel));
		expect(ok.location.searchParams.get('kratos_auth_error')).toBeNull();
		expect(jwksCalls()).toBe(warm + 1);
		// Another unknown kid within the minute: no refetch, refused
		stub.idSign = { key: rotated, kid: 'key-3' };
		const refused = await roundTrip(createTestClient(ctx.panel));
		expect(refused.location.searchParams.get('kratos_auth_error')).toBe('invalid_id_token');
		expect(jwksCalls()).toBe(warm + 1);
	});
});

describe('oauth.google(): callback rules', () => {
	it('refuses a state that is not this browser’s flow (no flow cookie, or another flow)', async () => {
		await link('admins', '1');
		const attacker = createTestClient(ctx.panel);
		const started = await start(attacker);
		const { code, state } = stub.approve(started.body.url);
		// The victim's browser opens the attacker's callback URL
		const victim = createTestClient(ctx.panel);
		const res = await victim.get('/auth/oauth/google/callback', { query: { code, state } });
		expect(res.status).toBe(302);
		expect(new URL(res.headers.get('location')!, 'http://x').searchParams.get('kratos_auth_error')).toBe(
			'invalid_state',
		);
		expect((await victim.get('/auth/me')).status).toBe(401);
	});

	it('binds the state to the provider name', async () => {
		const client = createTestClient(ctx.panel);
		const started = await start(client);
		const { code, state } = stub.approve(started.body.url);
		const res = await client.get('/auth/oauth/github/callback', { query: { code, state } });
		expect([302, 404]).toContain(res.status);
		expect((await client.get('/auth/me')).status).toBe(401);
	});

	it('checks the RFC 9207 iss parameter when present', async () => {
		await link('admins', '1');
		const wrong = await roundTrip(createTestClient(ctx.panel), {}, { iss: 'https://evil.example' });
		expect(wrong.location.searchParams.get('kratos_auth_error')).toBe('invalid_issuer');
		const right = await roundTrip(createTestClient(ctx.panel), {}, { iss: GOOGLE_ISSUER });
		expect(right.location.searchParams.get('kratos_auth_error')).toBeNull();
	});

	it('answers a provider error as a redirect with a code, not JSON', async () => {
		const client = createTestClient(ctx.panel);
		const started = await start(client);
		const state = new URL(started.body.url).searchParams.get('state')!;
		const res = await client.get('/auth/oauth/google/callback', { query: { error: 'access_denied', state } });
		expect(res.status).toBe(302);
		expect(new URL(res.headers.get('location')!, 'http://x').searchParams.get('kratos_auth_error')).toBe(
			'access_denied',
		);
	});

	it('limits redirect targets to same-origin paths and oauthRedirectOrigins', async () => {
		const client = createTestClient(ctx.panel);
		for (const redirect of [
			'https://evil.example/x',
			'//evil.example/x',
			'javascript:alert(1)',
			'/\\evil.example',
			// Dot segments a URL parser folds into `//evil.example` (a protocol-relative redirect)
			'/..//evil.example',
			'/.//evil.example',
			'/%2e%2e//evil.example',
			'/a/..//evil.example',
		]) {
			const res = await start(client, { redirect });
			expect({ redirect, status: res.status }).toEqual({ redirect, status: 400 });
		}
		expect((await start(client, { redirect: 'https://app.example/after' })).status).toBe(200);
	});
});

describe('oauth.google(): a confirm method for fresh auth (wave 6)', () => {
	type Methods = { code: string; details: { methods: Array<{ name: string; redirect?: boolean; label?: string }> } };
	afterEach(async () => {
		for (const key of ctx.store.counterKeys()) await ctx.store.counters.reset(key);
	});
	/** A signed-in admin whose session is not fresh (actingAs never counts). */
	const stale = async () => {
		const client = createTestClient(ctx.panel);
		await client.actingAs({ id: 1 });
		return client;
	};
	/** Start the confirmation, approve at the stub provider, come back. */
	const confirmTrip = async (client: TestClient) => {
		const started = await client.post<{ status: string; url: string }>('/auth/confirm/start', {
			method: 'google',
			redirect: '/admin/profile',
		});
		expect(started.status).toBe(200);
		expect(started.body.status).toBe('redirect');
		const { code, state } = stub.approve(started.body.url);
		const res = await client.get('/auth/oauth/google/callback', { query: { code, state } });
		return { started, res, location: new URL(res.headers.get('location') ?? '', 'http://localhost') };
	};

	it('is offered to a user with a Google identity, as a redirect method', async () => {
		await link('admins', '1');
		const refused = await (await stale()).post<Methods>('/auth/identities/google/unlink', {});
		expect(refused.status).toBe(403);
		expect(refused.body.code).toBe('fresh_auth_required');
		expect(refused.body.details.methods).toContainEqual({
			name: 'google',
			label: 'Sign in with Google',
			redirect: true,
		});
		// Not to a user without one
		const bob = createTestClient(ctx.panel);
		await bob.actingAs({ id: 2 });
		const theirs = await bob.get<{ methods: Array<{ name: string }> }>('/auth/confirm');
		expect(theirs.body.methods.map(m => m.name)).not.toContain('google');
	});

	it('forces a re-login (prompt=login, max_age=0) and stamps the session that started it', async () => {
		await link('admins', '1');
		const client = await stale();
		const { started, res, location } = await confirmTrip(client);
		const url = new URL(started.body.url);
		expect(url.searchParams.get('prompt')).toBe('login');
		expect(url.searchParams.get('max_age')).toBe('0');
		expect(res.status).toBe(302);
		expect(location.pathname).toBe('/admin/profile');
		expect(location.searchParams.get('kratos_auth')).toBe('confirmed');
		// The session is fresh now: the fresh-auth step of a link passes
		const linked = await client.post<{ url?: string; code?: string }>('/auth/identities/google/link', {});
		expect(linked.status).toBe(200);
		expect(linked.body.url).toBeTruthy();
	});

	it('rotates the session id like POST /auth/confirm: a copy of the old id is not made fresh', async () => {
		await link('admins', '1');
		const client = await stale();
		const before = client.cookie('kratos_admin_session')!;
		const beforeCsrf = await client.csrfToken();
		const { location } = await confirmTrip(client);
		expect(location.searchParams.get('kratos_auth')).toBe('confirmed');
		const after = client.cookie('kratos_admin_session');
		expect(after).toBeDefined();
		expect(after).not.toBe(before);
		// The confirming browser is fresh; the old id (in its grace period) is not
		expect((await client.post('/auth/identities/google/link', {})).status).toBe(200);
		// Someone else holding a copy of the old id and its CSRF token (what step-up guards against)
		const theirs = await fetch(`${client.apiUrl}/auth/identities/google/link`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				cookie: `kratos_admin_session=${before}`,
				'x-kratos-csrf': beforeCsrf,
				origin: client.baseUrl,
			},
			body: '{}',
		});
		expect(theirs.status).toBe(403);
		expect(((await theirs.json()) as { code?: string }).code).toBe('fresh_auth_required');
	});

	it('refuses an auth_time from before the flow (no re-login) and spends the budget', async () => {
		await link('admins', '1');
		const old = stub.idClaims;
		stub.idClaims = params => ({ ...old(params), auth_time: Math.floor(Date.now() / 1000) - 3600 });
		const client = await stale();
		const { location } = await confirmTrip(client);
		expect(location.searchParams.get('kratos_auth_error')).toBe('reauthentication_required');
		expect(ctx.store.counterKeys()).toContain('factor:google:admins:1');
		expect((await client.post('/auth/identities/google/link', {})).status).toBe(403);
		// No auth_time at all is refused too
		stub.idClaims = params => {
			const { auth_time: _drop, ...claims } = old(params) as Record<string, unknown>;
			return claims;
		};
		expect((await confirmTrip(client)).location.searchParams.get('kratos_auth_error')).toBe(
			'reauthentication_required',
		);
	});

	it("refuses a Google account that is not one of the user's identities", async () => {
		await link('admins', '1');
		const old = stub.idClaims;
		stub.idClaims = params => ({ ...old(params), sub: 'someone-else' });
		const client = await stale();
		const { location } = await confirmTrip(client);
		expect(location.searchParams.get('kratos_auth_error')).toBe('confirm_identity_mismatch');
		expect((await client.post('/auth/identities/google/link', {})).status).toBe(403);
	});

	it('is not a payload method: POST /auth/confirm refuses it without spending the budget', async () => {
		await link('admins', '1');
		const res = await (await stale()).post<{ code: string }>('/auth/confirm', { method: 'google', payload: {} });
		expect(res.status).toBe(400);
		expect(res.body.code).toBe('confirm_use_start');
		expect(ctx.store.counterKeys()).not.toContain('factor:google:admins:1');
	});
});

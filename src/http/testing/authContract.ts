/**
 * The contract suite's AUTH section (plan section 3, "Every HTTP adapter"): guards live in
 * core, adapters move headers and cookies. A real `Panel` with a `MemoryAuthStore` and
 * `memoryUsers` (no database) runs on the adapter under test: cookie flags; sign-in, `/me`,
 * logout; revocation on the next request; rotation on sign-in; CSRF on cookie writes (header,
 * and `_csrf` on a form route) and the Origin check; bearer tokens with abilities (403, 401
 * revoked/expired, no cookie fallback); two session guards over two user sources; the challenge
 * flow; the JSON-only API (415); step-up (`requireFreshAuth`, `POST /auth/confirm` rotating the
 * session) and an OAuth round trip (start, the SameSite=Lax flow cookie, the callback's 302) on
 * a stub provider (no network).
 *
 * Like the rest of the suite it must NOT import vitest: the caller injects the test tools.
 */
import net from 'node:net';
import { createHash, createHmac } from 'node:crypto';
import { Panel } from '../../Panel';
import { sessionGuard, tokenGuard } from '../../auth/guards';
import { password } from '../../auth/signin/password';
import { oauth } from '../../auth/signin/oauth/index';
import { memoryUsers } from '../../auth/users';
import { MemoryAuthStore } from '../../auth/store/memory';
import type { KratosHttpAdapter } from '../KratosHttpAdapter';
import { createTestClient } from './testClient';
import type { ContractSuiteTestTools } from './contractSuite';

const SECRET = 'contract-suite-auth-secret-0123456789abcdef';

/** A GitHub-like provider answering through `fetch` (no network): code → token → user. */
function stubGitHub() {
	const challenges = new Map<string, string>(); // code -> PKCE challenge
	const base = 'https://oauth-stub.invalid';
	const json = (body: unknown, status = 200) =>
		new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
	return {
		endpoints: {
			authorize: `${base}/authorize`,
			token: `${base}/token`,
			user: `${base}/user`,
			emails: `${base}/emails`,
		},
		approve(url: string): { code: string; state: string } {
			const params = new URL(url).searchParams;
			const code = `code-${challenges.size + 1}`;
			challenges.set(code, params.get('code_challenge') ?? '');
			return { code, state: params.get('state') ?? '' };
		},
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url === `${base}/token`) {
				const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')));
				const challenge = challenges.get(form.code);
				challenges.delete(form.code);
				const hash = createHash('sha256')
					.update(form.code_verifier ?? '')
					.digest('base64url');
				if (!challenge || hash !== challenge) return json({ error: 'invalid_grant' }, 400);
				return json({ access_token: 'stub-access-token', token_type: 'bearer' });
			}
			if (url === `${base}/user`) return json({ id: 4242, login: 'octo' });
			if (url === `${base}/emails`) return json([{ email: 'admin@example.com', primary: true, verified: true }]);
			return json({ error: 'not_found' }, 404);
		}) as typeof fetch,
	};
}

export function runAuthContractSection(
	name: string,
	createAdapter: () => KratosHttpAdapter,
	tools: ContractSuiteTestTools,
): void {
	const { describe, it, beforeAll, afterAll, expect } = tools;

	describe(`HTTP adapter contract: ${name} — auth (guards)`, () => {
		let panel: Panel;
		let store: MemoryAuthStore;
		let baseUrl: string;
		const admins = memoryUsers(
			[
				{ id: 1, email: 'admin@example.com', name: 'Admin', password: 'admin-password' },
				{ id: 2, email: 'second@example.com', name: 'Second', password: 'second-password' },
			],
			{ cost: 4 },
		);
		const players = memoryUsers(
			[{ id: 1, email: 'player@example.com', name: 'Player', password: 'player-password' }],
			{
				cost: 4,
			},
		);
		let challengeOn = false;
		const github = stubGitHub();

		beforeAll(async () => {
			store = new MemoryAuthStore();
			const adapter = createAdapter();
			panel = Panel.make('contract-auth').httpAdapter(adapter).adminClient(false);
			// X-Forwarded-Proto decides Secure/__Host- (only the https case sends it)
			// Loopback: the client connects to 127.0.0.1 (a wildcard bind can be shadowed on macOS)
			panel.http({ trustProxy: true, host: '127.0.0.1' });
			panel.auth({
				secret: SECRET,
				users: { admins, players },
				guards: {
					admin: sessionGuard({ users: 'admins' }),
					web: sessionGuard({ users: 'players' }),
					api: tokenGuard({ users: 'admins' }),
				},
				methods: [
					password(),
					oauth.github({
						clientId: 'contract-client',
						clientSecret: 'contract-secret',
						endpoints: github.endpoints,
						fetch: github.fetch,
						guards: ['admin'],
					}),
				],
				store,
			});
			panel.registerAuthChallenge({
				type: 'otp',
				isRequired: async user => challengeOn && user.id === '2',
				verify: async (_user, payload) => (payload as { code?: string })?.code === '111111',
			});
			panel.route('get', '/whoami', { auth: 'required' }, (req, reply) =>
				reply.json({ id: req.auth!.user.id, guard: req.auth!.guard, source: req.auth!.userSource }),
			);
			panel.route('post', '/write', { auth: 'required' }, (_req, reply) => reply.json({ ok: true }));
			panel.route('post', '/form', { auth: 'required', body: 'form' }, (req, reply) =>
				reply.json({ body: req.body }),
			);
			panel.route('get', '/play', { guard: 'web' }, (req, reply) =>
				reply.json({ id: req.auth!.user.id, source: req.auth!.userSource }),
			);
			panel.route('post', '/api/scores', { guard: 'api', abilities: ['scores:write'] }, (req, reply) =>
				reply.json({ user: req.auth!.user.id }),
			);
			panel.route('get', '/either', { guard: ['admin', 'api'] }, (req, reply) =>
				reply.json({ guard: req.auth!.guard }),
			);
			panel.route('post', '/fresh', { auth: 'required', freshAuth: { within: '5m' } }, (_req, reply) =>
				reply.json({ ok: true }),
			);
			await panel.start(0);
			baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
		});

		afterAll(async () => {
			await panel.stop();
		});

		const signIn = async (email = 'admin@example.com', password = 'admin-password') => {
			const client = createTestClient(panel);
			const session = await client.login({ email, password });
			return { client, session };
		};

		it('signs in with an HttpOnly, SameSite=Strict, Path=/ session cookie', async () => {
			const { client, session } = await signIn();
			const line = session.headers.getSetCookie().find(value => value.startsWith('kratos_admin_session='));
			expect(line).toBeDefined();
			expect(line).toMatch(/HttpOnly/i);
			expect(line).toMatch(/SameSite=Strict/i);
			expect(line).toMatch(/Path=\//);
			for (const value of session.headers.getSetCookie()) expect(value).toMatch(/HttpOnly/i);
			expect(client.cookie('kratos_admin_session')).toMatch(/^[A-Za-z0-9_-]{43}$/);
		});

		it('answers /auth/me and logs out', async () => {
			const { client, session } = await signIn();
			const me = await client.get<{ user: { id: string }; csrfToken: string }>('/auth/me');
			expect(me.status).toBe(200);
			expect(me.body.user.id).toBe('1');
			expect(me.body.csrfToken).toBe(session.csrfToken);
			const cookie = client.cookie('kratos_admin_session')!;
			expect((await client.post('/auth/logout')).status).toBe(200);
			expect((await client.get('/auth/me')).status).toBe(401);
			const replay = await fetch(`${baseUrl}/whoami`, { headers: { Cookie: `kratos_admin_session=${cookie}` } });
			await replay.arrayBuffer();
			expect(replay.status).toBe(401);
		});

		it('ends a revoked session on the next request', async () => {
			const { client } = await signIn('second@example.com', 'second-password');
			expect((await client.get('/whoami', { root: true })).status).toBe(200);
			await panel.auth().revokeSessions({ users: 'admins', id: 2 });
			expect((await client.get('/whoami', { root: true })).status).toBe(401);
		});

		it('rotates the session id on sign-in', async () => {
			const { client } = await signIn();
			const first = client.cookie('kratos_admin_session')!;
			await client.login({ email: 'admin@example.com', password: 'admin-password' });
			expect(client.cookie('kratos_admin_session')).not.toBe(first);
			const old = await fetch(`${baseUrl}/whoami`, { headers: { Cookie: `kratos_admin_session=${first}` } });
			await old.arrayBuffer();
			expect(old.status).toBe(401);
		});

		it('needs the CSRF token on cookie writes (header, or _csrf on a form route) and refuses a write without Origin', async () => {
			const { client } = await signIn();
			expect((await client.post('/write', {}, { root: true, csrf: false })).status).toBe(419);
			expect((await client.post('/write', {}, { root: true })).status).toBe(200);
			const token = await client.csrfToken();
			const form = await client.post<{ body: Record<string, string> }>(
				'/form',
				{ name: 'Ada', _csrf: token },
				{ root: true, form: true, csrf: false },
			);
			expect(form.status).toBe(200);
			expect(form.body.body.name).toBe('Ada');
			expect((await client.post('/form', { name: 'Ada' }, { root: true, form: true, csrf: false })).status).toBe(
				419,
			);
			expect((await client.post('/write', {}, { root: true, origin: false })).status).toBe(403);
			expect(
				(await client.post('/write', {}, { root: true, headers: { Origin: 'https://evil.example' } })).status,
			).toBe(403);
		});

		it('takes a bearer token with abilities: 403 missing ability, 401 revoked or expired, no cookie fallback', async () => {
			const auth = panel.auth();
			const writer = await auth.tokens.create({
				guard: 'api',
				user: { id: 1 },
				name: 'writer',
				abilities: ['scores:write'],
				expiresIn: '1d',
			});
			const reader = await auth.tokens.create({ guard: 'api', user: { id: 1 }, name: 'reader', expiresIn: '1d' });
			const api = createTestClient(panel).withToken(writer.plainText);
			expect((await api.post('/api/scores', {}, { root: true })).status).toBe(200);
			const missing = await createTestClient(panel)
				.withToken(reader.plainText)
				.post<{ code: string }>('/api/scores', {}, { root: true });
			expect(missing.status).toBe(403);
			expect(missing.body.code).toBe('missing_ability');
			await auth.tokens.revoke(writer.id);
			expect((await api.post('/api/scores', {}, { root: true })).status).toBe(401);

			// An expired token (written to the store with a past expiry)
			const key = createHmac('sha256', SECRET).update('kratosjs:key:auth:tokens').digest();
			const id = 'ExpiredTokenId000001';
			const secret = 'S'.repeat(40);
			await store.tokens.create({
				id,
				guard: 'api',
				userSource: 'admins',
				userId: '1',
				name: 'old',
				secretHash: createHmac('sha256', key).update(secret).digest('base64url'),
				abilities: ['scores:write'],
				createdAt: new Date(Date.now() - 3600_000),
				lastUsedAt: null,
				expiresAt: new Date(Date.now() - 1000),
			});
			const expired = createTestClient(panel).withToken(`kjs_${id}_${secret}`);
			expect((await expired.post('/api/scores', {}, { root: true })).status).toBe(401);

			// A valid cookie does not rescue an invalid token
			const { client } = await signIn();
			expect((await client.get('/either', { root: true })).body).toEqual({ guard: 'admin' });
			const bad = await client.get('/either', { root: true, headers: { Authorization: 'Bearer kjs_x_y' } });
			expect(bad.status).toBe(401);
			// And a token never reaches the panel API
			expect((await createTestClient(panel).withToken(reader.plainText).get('/meta')).status).toBe(401);
		});

		it('keeps two session guards over two user sources apart (the same user id in both)', async () => {
			const player = createTestClient(panel);
			await player.login({ guard: 'web', email: 'player@example.com', password: 'player-password' });
			expect((await player.get('/play', { root: true })).body).toEqual({ id: '1', source: 'players' });
			expect((await player.get('/whoami', { root: true })).status).toBe(401);
			const { client: admin } = await signIn();
			expect((await admin.get('/play', { root: true })).status).toBe(401);
			expect((await admin.get('/whoami', { root: true })).body).toEqual({
				id: '1',
				guard: 'admin',
				source: 'admins',
			});
		});

		it('runs a challenge on a pending session before the session exists', async () => {
			challengeOn = true;
			try {
				const client = createTestClient(panel);
				const session = await client.login({ email: 'second@example.com', password: 'second-password' });
				expect(session.body).toMatchObject({ status: 'challenge', challenge: { type: 'otp' } });
				expect(client.cookie('kratos_admin_session')).toBeUndefined();
				expect(client.cookie('kratos_admin_session_pending')).toBeDefined();
				expect((await client.get('/whoami', { root: true })).status).toBe(401);
				const wrong = await client.post('/auth/challenge', { type: 'otp', payload: { code: '000000' } });
				expect(wrong.status).toBe(401);
				const done = await client.post<{ status: string }>('/auth/challenge', {
					type: 'otp',
					payload: { code: '111111' },
				});
				expect(done.body.status).toBe('authenticated');
				expect((await client.get('/whoami', { root: true })).body).toEqual({
					id: '2',
					guard: 'admin',
					source: 'admins',
				});
			} finally {
				challengeOn = false;
			}
		});

		it('keeps a pending sign-in across GET /auth/me (no 419 on the challenge after it)', async () => {
			challengeOn = true;
			try {
				const client = createTestClient(panel);
				const session = await client.login({ email: 'second@example.com', password: 'second-password' });
				expect(session.body).toMatchObject({ status: 'challenge' });
				const pending = client.cookie('kratos_admin_session_pending');
				const me = await client.get<{ details?: { csrfToken?: string } }>('/auth/me');
				expect(me.status).toBe(401);
				// The pending cookie is neither cleared nor replaced by the signed-out answer
				expect(me.headers.getSetCookie().some(line => line.startsWith('kratos_admin_session_pending='))).toBe(
					false,
				);
				expect(client.cookie('kratos_admin_session_pending')).toBe(pending);
				const done = await client.post<{ status: string }>('/auth/challenge', {
					type: 'otp',
					payload: { code: '111111' },
				});
				expect(done.status).toBe(200);
				expect(done.body.status).toBe('authenticated');
			} finally {
				challengeOn = false;
			}
		});

		it('listens on 127.0.0.1, where another server cannot shadow the port (macOS flake)', async () => {
			const port = Number(new URL(baseUrl).port);
			const shadow = net.createServer();
			const outcome = await new Promise<string>(resolve => {
				shadow.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
				shadow.listen(port, '127.0.0.1', () => resolve('bound'));
			});
			if (outcome === 'bound') shadow.close();
			expect(outcome).toBe('EADDRINUSE');
		});

		it('logs out everywhere: every session of the user ends', async () => {
			const { client: first } = await signIn('second@example.com', 'second-password');
			const { client: second } = await signIn('second@example.com', 'second-password');
			expect((await first.post('/auth/logout', { everywhere: true })).status).toBe(200);
			expect((await second.get('/whoami', { root: true })).status).toBe(401);
		});

		it('ignores an Authorization header of another scheme (Basic, from a proxy)', async () => {
			const { client } = await signIn();
			const basic = { Authorization: 'Basic c3RhZ2luZzpwYXNz' };
			expect((await client.get('/whoami', { root: true, headers: basic })).status).toBe(200);
			expect((await client.post('/write', {}, { root: true, headers: basic })).status).toBe(200);
		});

		it('over https (trustProxy) uses a __Host- Secure cookie and clears it with Secure on logout', async () => {
			const https = { 'X-Forwarded-Proto': 'https' };
			const cookieOf = (res: Response, name: string) =>
				res.headers.getSetCookie().find(line => line.startsWith(`${name}=`));
			const csrf = await fetch(`${baseUrl}/kratosjs/api/auth/csrf`, { headers: https });
			const flow = cookieOf(csrf, '__Host-kratos_flow');
			expect(flow).toMatch(/Secure/);
			const { csrfToken } = (await csrf.json()) as { csrfToken: string };
			const host = new URL(baseUrl).host;
			const write = (path: string, token: string, cookie: string, body: unknown) =>
				fetch(`${baseUrl}/kratosjs/api${path}`, {
					method: 'POST',
					headers: {
						...https,
						'Content-Type': 'application/json',
						Origin: `https://${host}`,
						'X-Kratos-CSRF': token,
						Cookie: cookie,
					},
					body: JSON.stringify(body),
				});
			const login = await write('/auth/login', csrfToken, flow!.split(';')[0], {
				provider: 'password',
				email: 'admin@example.com',
				password: 'admin-password',
			});
			expect(login.status).toBe(200);
			const session = cookieOf(login, '__Host-kratos_admin_session');
			expect(session).toMatch(/Secure/);
			expect(session).toMatch(/Path=\//);
			expect(session).not.toMatch(/Domain=/i);
			const { csrfToken: sessionToken } = (await login.json()) as { csrfToken: string };
			const logout = await write('/auth/logout', sessionToken, session!.split(';')[0], {});
			expect(logout.status).toBe(200);
			await logout.arrayBuffer();
			const cleared = cookieOf(logout, '__Host-kratos_admin_session');
			expect(cleared).toMatch(/^__Host-kratos_admin_session=;/);
			expect(cleared).toMatch(/Secure/);
		});

		it('answers non-JSON bodies on the panel API with 415', async () => {
			const { client } = await signIn();
			const res = await fetch(`${baseUrl}/kratosjs/api/global-search`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					Origin: baseUrl,
					Cookie: `kratos_admin_session=${client.cookie('kratos_admin_session')}`,
					'X-Kratos-CSRF': await client.csrfToken(),
				},
				body: 'query=x',
			});
			expect(res.status).toBe(415);
			expect((await res.json()).code).toBe('unsupported_media_type');
		});

		it('step-up: requireFreshAuth answers 403 until POST /auth/confirm, which rotates the session', async () => {
			const client = createTestClient(panel);
			await client.actingAs({ id: 1 });
			const stale = await client.post<{ code: string }>('/fresh', {}, { root: true });
			expect(stale.status).toBe(403);
			expect(stale.body.code).toBe('fresh_auth_required');
			const before = client.cookie('kratos_admin_session');
			const wrong = await client.post('/auth/confirm', { method: 'password', payload: { password: 'nope' } });
			expect(wrong.status).toBe(401);
			const confirm = await client.post<{ status: string }>('/auth/confirm', {
				method: 'password',
				payload: { password: 'admin-password' },
			});
			expect(confirm.status).toBe(200);
			expect(confirm.body.status).toBe('confirmed');
			expect(client.cookie('kratos_admin_session')).not.toBe(before);
			expect((await client.post('/fresh', {}, { root: true })).status).toBe(200);
		});

		it('OAuth: start sets a SameSite=Lax flow cookie, the callback signs in with a 302', async () => {
			await store.identities.create({
				userSource: 'admins',
				provider: 'github',
				subject: '4242',
				userId: '1',
				emailAtLink: null,
				createdAt: new Date(),
			});
			try {
				const client = createTestClient(panel);
				await client.csrfToken();
				const started = await client.post<{ url: string }>('/auth/oauth/github/start', { redirect: '/after' });
				expect(started.status).toBe(200);
				const flowCookie = started.headers.getSetCookie().find(line => line.startsWith('kratos_oauth_flow='));
				expect(flowCookie).toMatch(/HttpOnly/i);
				expect(flowCookie).toMatch(/SameSite=Lax/i);
				const { code, state } = github.approve(started.body.url);
				// Another browser's callback: no flow, an error redirect, no session
				const stranger = createTestClient(panel);
				const refused = await stranger.get('/auth/oauth/github/callback', { query: { code, state } });
				expect(refused.status).toBe(302);
				expect(refused.headers.get('location')).toContain('kratos_auth_error=invalid_state');
				const res = await client.get('/auth/oauth/github/callback', { query: { code, state } });
				expect(res.status).toBe(302);
				expect(res.headers.get('location')).toBe('/after');
				const me = await client.get<{ user: { id: string } }>('/auth/me');
				expect(me.body.user.id).toBe('1');
			} finally {
				await store.identities.deleteForUser('admins', '1');
			}
		});
	});
}

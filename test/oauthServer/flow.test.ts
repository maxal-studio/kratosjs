import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineSignInMethod } from '../../src';
import { memoryUsers } from '../../src/http/testing';
import { ALICE, BOB } from '../authPanel';
import {
	answerOf,
	authorizeQuery,
	CALLBACK,
	connect,
	decide,
	fieldsOf,
	html,
	library,
	pkce,
	post,
	refresh,
	startOAuthPanel,
	type OAuthPanel,
} from './helpers';

let panel: OAuthPanel;
afterEach(async () => {
	vi.restoreAllMocks();
	vi.useRealTimers();
	await panel?.stop();
});
const MINUTE = 60_000;
/** Move the clock of this process (requests and timers go on). */
const later = (ms: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms });

describe('signing in an app', () => {
	it('goes from the browser to working tokens, and signs the app out again', async () => {
		panel = await startOAuthPanel();
		const { tokens, status } = await connect(panel);
		expect(status).toBe(200);
		expect(tokens).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'library:read library:write' });
		const read = await library(panel, tokens.access_token);
		expect(read.status).toBe(200);
		expect(read.body.user).toBe('1');
		expect(read.body.token).toMatchObject({ name: 'Example <Launcher>', clientId: 'launcher' });

		const next = await refresh(panel, tokens.refresh_token);
		expect(next.status).toBe(200);
		expect(next.body.refresh_token).not.toBe(tokens.refresh_token);
		expect((await library(panel, next.body.access_token)).status).toBe(200);
		// The previous one goes on until it expires: requests in flight are not cut off
		expect((await library(panel, tokens.access_token)).status).toBe(200);

		expect(await post(panel, '/oauth/revoke', { token: next.body.refresh_token })).toMatchObject({ status: 200 });
		expect((await library(panel, next.body.access_token)).status).toBe(401);
		expect((await refresh(panel, next.body.refresh_token)).body.error).toBe('invalid_grant');
		expect(panel.events.map(([name]) => name)).toEqual(['oauth_authorized', 'oauth_grant_revoked']);
		expect(panel.events[1][1]).toMatchObject({ reason: 'client', clientId: 'launcher', userId: '1' });
	});

	it('describes itself', async () => {
		panel = await startOAuthPanel();
		const response = await fetch(panel.url('/.well-known/oauth-authorization-server'));
		expect(await response.json()).toMatchObject({
			issuer: 'https://example.com',
			authorization_endpoint: 'https://example.com/oauth/authorize',
			token_endpoint: 'https://example.com/oauth/token',
			revocation_endpoint: 'https://example.com/oauth/revoke',
			code_challenge_methods_supported: ['S256'],
			token_endpoint_auth_methods_supported: ['none'],
			authorization_response_iss_parameter_supported: true,
		});
	});

	it('answers with the state and the issuer, on the port the app listens on', async () => {
		panel = await startOAuthPanel();
		const response = await decide(await panel.browser(), authorizeQuery(pkce().challenge));
		expect(response.status).toBe(303);
		expect(response.headers.get('location')!.startsWith(`${CALLBACK}?`)).toBe(true);
		const answer = answerOf(response);
		expect(answer.get('state')).toBe('xyz');
		expect(answer.get('iss')).toBe('https://example.com');
		expect(response.headers.get('cache-control')).toBe('no-store');
	});

	it('keeps the tokens and codes out of the store', async () => {
		panel = await startOAuthPanel();
		const { tokens, code } = await connect(panel);
		const stored = JSON.stringify(await panel.grants.listForUser('admins', '1'));
		for (const value of [code, tokens.access_token, tokens.refresh_token]) {
			// The secret part: 40 characters or more. Don't split at '_', a secret can contain it
			expect(stored).not.toContain(value.slice(-40));
		}
	});
});

describe('the authorization request', () => {
	it('sends a signed-out user to the login page and back', async () => {
		panel = await startOAuthPanel();
		const url = authorizeQuery(pkce().challenge);
		const response = await panel.client().get(url, html);
		expect(response.status).toBe(303);
		const location = new URL(response.headers.get('location')!, 'http://x');
		expect(location.pathname).toBe('/login');
		expect(location.searchParams.get('redirect')).toBe(url);
	});

	it("sends the views' client router to load the page as a document", async () => {
		panel = await startOAuthPanel();
		const url = authorizeQuery(pkce().challenge);
		const response = await (await panel.browser()).get(url, { root: true, headers: { 'X-Kratos-View': 'true' } });
		expect(response.status).toBe(409);
		expect(response.headers.get('x-kratos-location')).toBe(url);
	});

	it('gives the login page what a provider sign-in reported, and does not keep it', async () => {
		panel = await startOAuthPanel();
		const url = authorizeQuery(pkce().challenge);
		const response = await panel.client().get(`${url}&kratos_auth=challenge&kratos_auth_error=a%26b`, html);
		const location = new URL(response.headers.get('location')!, 'http://x');
		expect(location.searchParams.get('kratos_auth')).toBe('challenge');
		expect(location.searchParams.get('kratos_auth_error')).toBe(null);
		expect(location.searchParams.get('redirect')).toBe(url);
	});

	it.each([
		['an unknown client', { client_id: 'other' }],
		['no client', { client_id: undefined }],
		['no address', { redirect_uri: undefined }],
		['another path', { redirect_uri: 'http://127.0.0.1:49152/other' }],
		['another host', { redirect_uri: 'http://127.0.0.1.evil.com/callback' }],
		["another client's address", { redirect_uri: 'https://viewer.example/cb?a=1' }],
	])('answers %s with a page, never with a redirect', async (_name, overrides) => {
		panel = await startOAuthPanel();
		for (const client of [panel.client(), await panel.browser()]) {
			const response = await client.get<string>(authorizeQuery(pkce().challenge, overrides), html);
			expect(response.status).toBe(400);
			expect(response.headers.get('location')).toBe(null);
			expect(response.headers.get('content-type')).toContain('text/html');
		}
	});

	it('refuses a client or an address that is there twice', async () => {
		panel = await startOAuthPanel();
		const browser = await panel.browser();
		for (const extra of ['client_id=launcher', `redirect_uri=${encodeURIComponent(CALLBACK)}`]) {
			const response = await browser.get(`${authorizeQuery(pkce().challenge)}&${extra}`, html);
			expect(response.status).toBe(400);
			expect(response.headers.get('location')).toBe(null);
		}
	});

	it.each([
		['response_type', { response_type: 'token' }, 'unsupported_response_type'],
		['no response_type', { response_type: undefined }, 'invalid_request'],
		['no PKCE', { code_challenge: undefined }, 'invalid_request'],
		['a plain challenge', { code_challenge_method: 'plain' }, 'invalid_request'],
		['no challenge method', { code_challenge_method: undefined }, 'invalid_request'],
		['a short challenge', { code_challenge: 'abc' }, 'invalid_request'],
		['no scope', { scope: undefined }, 'invalid_scope|invalid_request'],
		['an unknown scope', { scope: 'library:read admin' }, 'invalid_scope'],
		['the wildcard', { scope: '*' }, 'invalid_scope'],
		['a long state', { state: 'x'.repeat(513) }, 'invalid_request'],
	])('tells the app about %s, once the user is signed in', async (_name, overrides, error) => {
		panel = await startOAuthPanel();
		const url = authorizeQuery(pkce().challenge, overrides);
		const signedOut = await panel.client().get(url, html);
		expect(signedOut.headers.get('location')).toMatch(/^\/login\?/);
		const response = await (await panel.browser()).get(url, html);
		expect(response.status).toBe(303);
		expect(response.headers.get('location')!.startsWith(CALLBACK)).toBe(true);
		expect(answerOf(response).get('error')).toMatch(new RegExp(`^(${error})$`));
		expect(answerOf(response).get('iss')).toBe('https://example.com');
	});

	it('refuses a parameter that is there twice', async () => {
		panel = await startOAuthPanel();
		const url = `${authorizeQuery(pkce().challenge)}&scope=library%3Aread`;
		expect(answerOf(await (await panel.browser()).get(url, html)).get('error')).toBe('invalid_request');
		// …also after the way through the login page
		const login = await panel.client().get(url, html);
		const back = new URL(login.headers.get('location')!, 'http://x').searchParams.get('redirect')!;
		expect(answerOf(await (await panel.browser()).get(back, html)).get('error')).toBe('invalid_request');
	});

	it('gives a client only its own scopes', async () => {
		panel = await startOAuthPanel();
		const url = authorizeQuery(pkce().challenge, {
			client_id: 'viewer',
			redirect_uri: 'https://viewer.example/cb?a=1',
			scope: 'library:write',
		});
		expect(answerOf(await (await panel.browser()).get(url, html)).get('error')).toBe('invalid_scope');
	});

	it('gives a user only what they may grant, now and later', async () => {
		let allowed: string[] = ['library:read', 'library:write'];
		panel = await startOAuthPanel({ grantable: () => allowed });
		const { tokens } = await connect(panel);
		allowed = ['library:read'];
		const url = authorizeQuery(pkce().challenge);
		expect(answerOf(await (await panel.browser()).get(url, html)).get('error')).toBe('invalid_scope');
		expect((await refresh(panel, tokens.refresh_token)).body.scope).toBe('library:read');
	});
});

describe('the consent page', () => {
	it('shows the app, the user and the scopes, escaped, and nothing can frame or script it', async () => {
		panel = await startOAuthPanel({ configure: p => void p.http({ securityHeaders: false }) });
		const page = await (await panel.browser()).get<string>(authorizeQuery(pkce().challenge), html);
		expect(page.body).toContain('Example &lt;Launcher&gt;');
		expect(page.body).not.toContain('<Launcher>');
		expect(page.body).toContain('alice@example.com');
		expect(page.body).toContain('See your library');
		expect(page.body).not.toContain('<script');
		const csp = page.headers.get('content-security-policy')!;
		expect(csp).toContain("default-src 'none'");
		expect(csp).toContain("frame-ancestors 'none'");
		expect(csp).toContain("form-action 'self' http://127.0.0.1:49152");
		expect(page.headers.get('x-frame-options')).toBe('DENY');
		expect(page.headers.get('cache-control')).toBe('no-store');
	});

	it('tells the app that the user said no', async () => {
		panel = await startOAuthPanel();
		const response = await decide(await panel.browser(), authorizeQuery(pkce().challenge), 'deny');
		expect(answerOf(response).get('error')).toBe('access_denied');
		expect(answerOf(response).get('state')).toBe('xyz');
		expect(await panel.grants.listForUser('admins', '1')).toEqual([]);
		expect(panel.events.map(([name]) => name)).toEqual(['oauth_denied']);
	});

	it('takes no answer from another site, not even a trusted one, or without the token', async () => {
		panel = await startOAuthPanel({
			configure: p => void p.http({ cors: { origin: ['https://trusted.example'], credentials: true } }),
		});
		const browser = await panel.browser();
		const page = await browser.get<string>(authorizeQuery(pkce().challenge), html);
		const fields = { ...fieldsOf(page.body), decision: 'allow' };
		const send = (body: Record<string, string>, headers: Record<string, string> = {}) =>
			browser.post('/oauth/authorize', body, {
				root: true,
				form: true,
				csrf: false,
				headers: { Accept: 'text/html', ...headers },
			});
		const cross = { Origin: 'https://trusted.example', 'Sec-Fetch-Site': 'cross-site' };
		const { _csrf: _token, ...without } = fields;
		for (const response of [
			await send(fields, cross),
			await send(without),
			await send({ ...fields, _csrf: 'wrong' }),
			await send({ ...fields, decision: 'maybe' }),
			await browser.post('/oauth/authorize', fields, { root: true, csrf: false }),
		]) {
			expect(response.status).toBe(400);
			expect(response.headers.get('location')).toBe(null);
		}
		expect(await panel.grants.listForUser('admins', '1')).toEqual([]);
		expect((await send(fields)).status).toBe(303);
	});

	it('checks everything again when the form comes back', async () => {
		panel = await startOAuthPanel();
		const browser = await panel.browser();
		const page = await browser.get<string>(authorizeQuery(pkce().challenge), html);
		const send = (changes: Record<string, string>) =>
			browser.post(
				'/oauth/authorize',
				{ ...fieldsOf(page.body), decision: 'allow', ...changes },
				{ ...html, form: true, csrf: false },
			);
		expect((await send({ redirect_uri: 'https://evil.example/' })).status).toBe(400);
		expect(answerOf(await send({ scope: 'admin' })).get('error')).toBe('invalid_scope');
		expect(answerOf(await send({ code_challenge_method: 'plain' })).get('error')).toBe('invalid_request');
		expect(await panel.grants.listForUser('admins', '1')).toEqual([]);
	});

	it('asks for a new sign-in when the last one is long ago', async () => {
		panel = await startOAuthPanel();
		const browser = await panel.browser();
		const url = authorizeQuery(pkce().challenge);
		const consent = await browser.get<string>(url, html);
		later(6 * MINUTE);
		const page = await browser.get<string>(url, html);
		expect(page.body).toContain('value="signin"');
		expect(page.body).not.toContain('value="allow"');
		// The old page does not help either
		const old = await browser.post<string>(
			'/oauth/authorize',
			{ ...fieldsOf(consent.body), decision: 'allow' },
			{ ...html, form: true, csrf: false },
		);
		expect(old.body).toContain('value="signin"');
		// "Sign in again" ends the session, or the login page could send the user straight back
		const response = await decide(browser, url, 'signin');
		expect(response.status).toBe(303);
		const location = new URL(response.headers.get('location')!, 'http://x');
		expect(location.pathname).toBe('/login');
		expect((await browser.get(url, html)).status).toBe(303);
		const back = location.searchParams.get('redirect')!;
		const again = await (await panel.browser()).get<string>(back, html);
		expect(again.body).toContain('value="allow"');
	});

	it('asks a user without any way to confirm to sign in again, too', async () => {
		// As with GitHub only: nothing to answer POST /auth/confirm with, but a new sign-in works
		const badge = defineSignInMethod({
			name: 'badge',
			button: { label: 'Badge', type: 'credentials', fields: [] },
			authenticate: async ({ users }) => users.findById('1'),
		});
		panel = await startOAuthPanel({ auth: { methods: [badge] } });
		const browser = await panel.browser();
		later(6 * MINUTE);
		const page = await browser.get<string>(authorizeQuery(pkce().challenge), html);
		expect(page.status).toBe(200);
		expect(page.body).toContain('value="signin"');
	});

	it('does not ask again and again for a method the new sign-in did not have', async () => {
		const methods = ['password'];
		panel = await startOAuthPanel({ auth: { freshAuth: { require: { 'oauth.authorize': { methods } } } } });
		const url = authorizeQuery(pkce().challenge);
		// actingAs() signs in without a password
		const response = await (await panel.browser()).get(url, html);
		expect(answerOf(response).get('error')).toBe('access_denied');
		const signedIn = panel.client();
		await signedIn.login({ guard: 'web', email: 'alice@example.com', password: ALICE.password });
		expect((await signedIn.get<string>(url, html)).body).toContain('value="allow"');
	});

	it("keeps the session's user when the app's serializer gives out another id", async () => {
		const users = memoryUsers([ALICE, BOB]);
		const own = { ...users, serialize: async () => ({ id: '2', email: 'x@example.com' }) };
		panel = await startOAuthPanel({ auth: { users: { admins: own as typeof users } } });
		await connect(panel);
		expect(await panel.grants.listForUser('admins', '1')).toHaveLength(1);
		const apps = await (await panel.browser(1)).get<{ apps: unknown[] }>('/auth/connected-apps');
		expect(apps.body.apps).toHaveLength(1);
	});

	it('can be told not to ask', async () => {
		panel = await startOAuthPanel({ auth: { freshAuth: { require: { 'oauth.authorize': false } } } });
		const browser = await panel.browser();
		later(6 * MINUTE);
		const page = await browser.get<string>(authorizeQuery(pkce().challenge), html);
		expect(page.body).toContain('value="allow"');
	});

	it('gives nothing to a session that ended while it was approved', async () => {
		panel = await startOAuthPanel();
		const create = panel.grants.create.bind(panel.grants);
		vi.spyOn(panel.grants, 'create').mockImplementation(async grant => {
			await panel.panel.auth().revokeSessions({ id: 1 });
			await create(grant);
		});
		const response = await decide(await panel.browser(), authorizeQuery(pkce().challenge));
		expect(response.headers.get('location')).toMatch(/^\/login\?/);
		expect(await panel.grants.listForUser('admins', '1')).toEqual([]);
	});
});

describe('the code', () => {
	it.each([
		['the wrong verifier', { code_verifier: pkce().verifier }],
		['a verifier that is too short', { code_verifier: 'short' }],
		['another client', { client_id: 'viewer' }],
		['another address', { redirect_uri: 'http://127.0.0.1:49153/callback' }],
	])('is spent by %s', async (_name, wrong) => {
		panel = await startOAuthPanel();
		const { verifier, challenge } = pkce();
		const approved = await decide(await panel.browser(), authorizeQuery(challenge));
		const right = {
			grant_type: 'authorization_code',
			client_id: 'launcher',
			redirect_uri: CALLBACK,
			code: answerOf(approved).get('code')!,
			code_verifier: verifier,
		};
		expect((await post(panel, '/oauth/token', { ...right, ...wrong })).body.error).toBe('invalid_grant');
		expect((await post(panel, '/oauth/token', right)).body.error).toBe('invalid_grant');
	});

	it('works for a minute', async () => {
		panel = await startOAuthPanel();
		const { verifier, challenge } = pkce();
		const approved = await decide(await panel.browser(), authorizeQuery(challenge));
		later(MINUTE + 1);
		const response = await post(panel, '/oauth/token', {
			grant_type: 'authorization_code',
			client_id: 'launcher',
			redirect_uri: CALLBACK,
			code: answerOf(approved).get('code')!,
			code_verifier: verifier,
		});
		expect(response.body.error).toBe('invalid_grant');
	});

	it('ends the grant when it comes a second time', async () => {
		panel = await startOAuthPanel();
		const { exchange, tokens } = await connect(panel);
		expect((await post(panel, '/oauth/token', exchange)).body.error).toBe('invalid_grant');
		expect((await library(panel, tokens.access_token)).status).toBe(401);
		expect(panel.events.at(-1)).toMatchObject(['oauth_grant_revoked', { reason: 'code_reused' }]);
	});

	it('gives tokens to one of several parallel exchanges at most', async () => {
		panel = await startOAuthPanel();
		const { verifier, challenge } = pkce();
		const approved = await decide(await panel.browser(), authorizeQuery(challenge));
		const exchange = {
			grant_type: 'authorization_code',
			client_id: 'launcher',
			redirect_uri: CALLBACK,
			code: answerOf(approved).get('code')!,
			code_verifier: verifier,
		};
		const answers = await Promise.all(Array.from({ length: 6 }, () => post(panel, '/oauth/token', exchange)));
		expect(answers.filter(answer => answer.status === 200).length).toBe(1);
	});
});

describe('the token endpoint', () => {
	it('reads forms only, without cookies or a CSRF token, and is never cached', async () => {
		panel = await startOAuthPanel();
		const { exchange } = await connect(panel);
		const json = await fetch(panel.url('/oauth/token'), {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(exchange),
		});
		expect(json.status).toBe(400);
		expect(((await json.json()) as any).error).toBe('invalid_request');
		expect(json.headers.get('cache-control')).toBe('no-store');
	});

	it.each([
		['grant_type=password&client_id=launcher', 400, 'unsupported_grant_type'],
		['client_id=launcher', 400, 'invalid_request'],
		['grant_type=refresh_token&client_id=other&refresh_token=x', 401, 'invalid_client'],
		['grant_type=refresh_token&refresh_token=x', 400, 'invalid_request'],
		['grant_type=refresh_token&client_id=launcher&refresh_token=x', 400, 'invalid_grant'],
		[
			'grant_type=refresh_token&grant_type=refresh_token&client_id=launcher&refresh_token=x',
			400,
			'invalid_request',
		],
		['grant_type=authorization_code&client_id=launcher&code=x&code_verifier=y', 400, 'invalid_request'],
	])('answers %s', async (body, status, error) => {
		panel = await startOAuthPanel();
		const response = await post(panel, '/oauth/token', body);
		expect(response.status).toBe(status);
		expect(response.body.error).toBe(error);
	});

	it('answers an address that fails again and again with 429, but never a valid request', async () => {
		panel = await startOAuthPanel();
		const { tokens } = await connect(panel);
		await Promise.all(Array.from({ length: 100 }, () => refresh(panel, 'nonsense')));
		const blocked = await refresh(panel, 'nonsense');
		expect(blocked.status).toBe(429);
		expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
		const next = await refresh(panel, tokens.refresh_token);
		expect(next.status).toBe(200);
		expect((await post(panel, '/oauth/revoke', { token: next.body.refresh_token })).status).toBe(200);
		expect((await library(panel, next.body.access_token)).status).toBe(401);
	});
});

describe('refreshing', () => {
	it('gives an app that lost the answer the same refresh token again, for a moment', async () => {
		panel = await startOAuthPanel();
		const { tokens } = await connect(panel);
		const lost = await refresh(panel, tokens.refresh_token);
		const again = await refresh(panel, tokens.refresh_token);
		expect(again.status).toBe(200);
		expect(again.body.refresh_token).toBe(lost.body.refresh_token);
		expect(again.body.access_token).not.toBe(lost.body.access_token);
		expect((await library(panel, lost.body.access_token)).status).toBe(200);
		expect((await refresh(panel, again.body.refresh_token)).status).toBe(200);
	});

	it('signs the app out when a used token comes later', async () => {
		panel = await startOAuthPanel();
		const { tokens } = await connect(panel);
		const next = await refresh(panel, tokens.refresh_token);
		later(31_000);
		expect((await refresh(panel, tokens.refresh_token)).body.error).toBe('invalid_grant');
		expect((await refresh(panel, next.body.refresh_token)).body.error).toBe('invalid_grant');
		expect((await library(panel, next.body.access_token)).status).toBe(401);
		expect(panel.events.at(-1)).toMatchObject(['oauth_grant_revoked', { reason: 'refresh_reused' }]);
	});

	it('signs the app out at once when its successor was used too, or without a grace period', async () => {
		panel = await startOAuthPanel();
		const first = (await connect(panel)).tokens;
		const second = (await refresh(panel, first.refresh_token)).body;
		await refresh(panel, second.refresh_token);
		expect((await refresh(panel, first.refresh_token)).body.error).toBe('invalid_grant');
		expect(await panel.grants.listForUser('admins', '1')).toEqual([]);
		await panel.stop();

		panel = await startOAuthPanel({ oauth: { refreshGrace: 0 } });
		const { tokens } = await connect(panel);
		await refresh(panel, tokens.refresh_token);
		await refresh(panel, tokens.refresh_token);
		expect(await panel.grants.listForUser('admins', '1')).toEqual([]);
	});

	it('keeps an app signed in that refreshes several times at once', async () => {
		panel = await startOAuthPanel();
		const { tokens } = await connect(panel);
		const answers = await Promise.all(Array.from({ length: 4 }, () => refresh(panel, tokens.refresh_token)));
		expect(answers.map(answer => answer.status)).toEqual([200, 200, 200, 200]);
		expect(new Set(answers.map(answer => answer.body.refresh_token)).size).toBe(1);
		for (const answer of answers) expect((await library(panel, answer.body.access_token)).status).toBe(200);
	});

	it('works for the client it was given to, and only narrows', async () => {
		panel = await startOAuthPanel();
		const { tokens } = await connect(panel);
		const other = await refresh(panel, tokens.refresh_token, { client_id: 'viewer' });
		expect(other.body.error).toBe('invalid_grant');
		const narrow = await refresh(panel, tokens.refresh_token, { scope: 'library:write' });
		expect(narrow.body.scope).toBe('library:write');
		expect((await library(panel, narrow.body.access_token)).status).toBe(403);
		expect((await refresh(panel, narrow.body.refresh_token, { scope: 'admin' })).body.error).toBe('invalid_scope');
		expect((await refresh(panel, narrow.body.refresh_token)).body.scope).toBe('library:read library:write');
	});

	it('ends after the time without a refresh, and at the end of the grant whatever happens', async () => {
		const HOUR = 60 * MINUTE;
		panel = await startOAuthPanel({ oauth: { refreshTokenTtl: '2h', grantTtl: '3h' } });
		const idle = (await connect(panel)).tokens;
		let used = (await connect(panel)).tokens;
		later(1.5 * HOUR);
		used = (await refresh(panel, used.refresh_token)).body;
		later(HOUR);
		expect((await refresh(panel, idle.refresh_token)).body.error).toBe('invalid_grant');
		const last = await refresh(panel, used.refresh_token);
		expect(last.status).toBe(200);
		// The access token does not outlive the grant either
		expect(last.body.expires_in).toBeLessThanOrEqual(30 * 60);
		later(HOUR);
		expect((await refresh(panel, last.body.refresh_token)).body.error).toBe('invalid_grant');
		expect((await library(panel, last.body.access_token)).status).toBe(401);
	});

	it('refuses made-up tokens without ending anything', async () => {
		panel = await startOAuthPanel();
		const { tokens } = await connect(panel);
		const [head, number, mac] = tokens.refresh_token.split('.');
		for (const token of [
			`${head}.2.${mac}`,
			`${head}.${number}.${mac.slice(0, -2)}AA`,
			`${head}.0.${mac}`,
			`${head}.999.${mac}`,
			head,
		]) {
			expect((await refresh(panel, token)).body.error).toBe('invalid_grant');
			await post(panel, '/oauth/revoke', { token });
		}
		expect((await refresh(panel, tokens.refresh_token)).status).toBe(200);
	});
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Panel, oauthServer, sessionGuard, tokenGuard, type OAuthServerOptions } from '../../src';
import { resolveOAuthServer } from '../../src/auth/oauthServer/options';
import { resolveGuard } from '../../src/auth/guards';
import { InMemoryHttpAdapter, MemoryAuthStore, memoryUsers } from '../../src/http/testing';
import { ALICE, SECRET } from '../authPanel';
import { OPTIONS, startOAuthPanel, type OAuthPanel } from './helpers';

const guards = {
	admin: resolveGuard('admin', sessionGuard({ users: 'admins' }), 'admin'),
	web: resolveGuard('web', sessionGuard({ users: 'players' }), 'admin'),
	app: resolveGuard('app', tokenGuard({ users: 'players' }), 'admin'),
};
const client = OPTIONS.clients[0];
const resolve = (changes: Partial<OAuthServerOptions>, production = false) =>
	resolveOAuthServer(oauthServer({ ...OPTIONS, ...changes }), guards, production);

describe('oauthServer({ ... })', () => {
	it('resolves the defaults', () => {
		expect(resolve({})).toMatchObject({
			accessTokenMs: 3_600_000,
			refreshTokenMs: 30 * 86_400_000,
			grantMs: 180 * 86_400_000,
			refreshGraceMs: 30_000,
		});
		expect(resolve({ issuer: 'http://localhost:3000' }).issuer).toBe('http://localhost:3000');
	});

	it.each<[string, Partial<OAuthServerOptions>, RegExp]>([
		['a path in the issuer', { issuer: 'https://example.com/' }, /origin/],
		['an http issuer', { issuer: 'http://example.com' }, /https/],
		['no issuer', { issuer: undefined as never }, /issuer/],
		['a token guard to sign in with', { signInWith: 'app' }, /session guard/],
		['a session guard to issue', { issue: 'web' }, /token guard/],
		['a guard that is not there', { issue: 'nope' }, /token guard/],
		['guards of other users', { signInWith: 'admin' }, /same users/],
		['no scopes', { scopes: {} }, /scope/],
		['the wildcard', { scopes: { '*': 'All' } }, /scope name/],
		['a scope with a space', { scopes: { 'a b': 'x' } }, /scope name/],
		['a scope without a description', { scopes: { a: '' } }, /description/],
		['no clients', { clients: [] }, /client/],
		['a client twice', { clients: [client, client] }, /twice/],
		['a bad client id', { clients: [{ ...client, id: 'a b' }] }, /client id/],
		['a client without a name', { clients: [{ ...client, name: ' ' }] }, /name/],
		['a client without addresses', { clients: [{ ...client, redirectUris: [] }] }, /redirectUris/],
		['localhost', { clients: [{ ...client, redirectUris: ['http://localhost/cb'] }] }, /127\.0\.0\.1/],
		['a scope the server does not have', { clients: [{ ...client, scopes: ['x'] }] }, /not one of scopes/],
		['a client without scopes', { clients: [{ ...client, scopes: [] }] }, /scopes/],
		['an access token that outlives the refresh token', { accessTokenTtl: '40d' }, /at least as long/],
		['a bad duration', { refreshTokenTtl: 'soon' }, /lifetime/],
		['a long grace period', { refreshGrace: '1h' }, /5 minutes/],
		['a login page elsewhere', { loginPath: 'https://evil.example/login' }, /path on this site/],
	])('refuses %s', (_name, changes, message) => expect(() => resolve(changes)).toThrow(message));

	it('wants https in production', () => {
		expect(() => resolve({ issuer: 'http://localhost:3000' }, true)).toThrow(/https/);
	});

	it('refuses a plain object', () => {
		expect(() => resolveOAuthServer({ options: OPTIONS }, guards)).toThrow(/oauthServer\(/);
	});
});

describe('start()', () => {
	let panel: OAuthPanel | undefined;
	afterEach(async () => {
		vi.unstubAllEnvs();
		await panel?.stop();
		panel = undefined;
	});

	it('needs the login page of a guard that is not the panel guard', async () => {
		await expect(startOAuthPanel({ oauth: { loginPath: undefined } })).rejects.toThrow(/loginPath/);
	});

	it("knows the admin's login page", async () => {
		panel = await startOAuthPanel({ oauth: { signInWith: 'admin', loginPath: undefined } });
		const response = await panel
			.client()
			.get('/oauth/authorize?client_id=launcher&redirect_uri=http://127.0.0.1/callback', {
				root: true,
			});
		expect(response.headers.get('location')).toMatch(/^\/[a-z]*\/?login\?redirect=/);
	});

	it('refuses a fresh-auth rule nobody could satisfy', async () => {
		const rule = { require: { 'oauth.authorize': { methods: ['totp'] } } };
		for (const signInCounts of [false, ['password']]) {
			await expect(startOAuthPanel({ auth: { freshAuth: { ...rule, signInCounts } } })).rejects.toThrow(
				/oauth\.authorize/,
			);
		}
		panel = await startOAuthPanel({ auth: { freshAuth: { ...rule, signInCounts: ['totp'] } } });
	});

	it('needs a store, or a database', async () => {
		const own = new Proxy(new MemoryAuthStore(), { getPrototypeOf: () => Object.prototype });
		const make = () =>
			Panel.make('admin')
				.httpAdapter(new InMemoryHttpAdapter())
				.adminClient(false)
				.auth({
					secret: SECRET,
					users: { players: memoryUsers([ALICE]) },
					guards: {
						admin: sessionGuard({ users: 'players' }),
						web: sessionGuard({ users: 'players' }),
						app: tokenGuard({ users: 'players' }),
					},
					store: own,
					oauthServer: oauthServer(OPTIONS),
				});
		await expect(make().start(0)).rejects.toThrow(/oauthServer/);
	});

	it('refuses the store in memory in production', async () => {
		vi.stubEnv('NODE_ENV', 'production');
		await expect(startOAuthPanel()).rejects.toThrow(/MemoryAuthStore|MemoryOAuthServerStore/);
	});

	it('keeps the routes on a viewsOnly() panel, at the root whatever the base path is', async () => {
		panel = await startOAuthPanel({ configure: p => void p.path('/').viewsOnly() });
		expect((await fetch(panel.url('/.well-known/oauth-authorization-server'))).status).toBe(200);
		expect((await fetch(panel.url('/oauth/authorize'))).status).toBe(400);
	});
});

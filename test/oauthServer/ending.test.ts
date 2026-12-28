import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryUsers } from '../../src/http/testing';
import { ALICE, BOB, OLD_SECRET, SECRET } from '../authPanel';
import {
	authorizeQuery,
	connect,
	decide,
	library,
	OPTIONS,
	pkce,
	post,
	refresh,
	startOAuthPanel,
	type OAuthPanel,
} from './helpers';
import { oauthServer } from '../../src';

let panel: OAuthPanel;
afterEach(async () => {
	vi.useRealTimers();
	await panel?.stop();
});

/** The app can do nothing any more. */
async function expectEnded(tokens: { access_token: string; refresh_token: string }): Promise<void> {
	expect((await library(panel, tokens.access_token)).status).toBe(401);
	expect((await refresh(panel, tokens.refresh_token)).body.error).toBe('invalid_grant');
}

describe('connected apps', () => {
	it('lists them for the user, who can disconnect their own only', async () => {
		panel = await startOAuthPanel();
		const { tokens } = await connect(panel);
		await connect(panel, 2);
		await decide(await panel.browser(), authorizeQuery(pkce().challenge)); // approved, never used

		const browser = await panel.browser();
		const { body } = await browser.get<any>('/auth/connected-apps');
		expect(body.apps).toEqual([
			{
				id: expect.any(String),
				clientId: 'launcher',
				name: 'Example <Launcher>',
				scopes: [
					{ name: 'library:read', description: 'See your library' },
					{ name: 'library:write', description: 'Change your library' },
				],
				createdAt: expect.any(String),
				lastUsedAt: expect.any(String),
				expiresAt: expect.any(String),
			},
		]);
		const path = `/auth/connected-apps/${body.apps[0].id}/disconnect`;
		expect((await (await panel.browser(2)).post(path)).status).toBe(404);
		expect((await browser.post(path, {}, { csrf: false })).status).toBe(419);
		expect((await panel.client().post(path)).status).not.toBe(200);
		expect((await browser.post(path)).body).toEqual({ status: 'disconnected' });
		expect((await browser.post(path)).status).toBe(404);
		await expectEnded(tokens);
		expect(panel.events.at(-1)).toMatchObject(['oauth_grant_revoked', { reason: 'user' }]);
	});

	it('takes a session of the sign-in guard only', async () => {
		panel = await startOAuthPanel();
		expect((await (await panel.browser(1, 'admin')).get('/auth/connected-apps')).status).toBe(401);
		const { tokens } = await connect(panel);
		const app = await panel.client().withToken(tokens.access_token).get('/auth/connected-apps');
		expect(app.status).toBe(401);
	});

	it('are there in code too, and tokens.revoke() ends one', async () => {
		panel = await startOAuthPanel();
		const auth = panel.panel.auth();
		const first = (await connect(panel)).tokens;
		const second = (await connect(panel)).tokens;
		const [{ id }] = await auth.oauth.grants.list({ id: 1 });
		expect(await auth.oauth.grants.revoke(id, { id: 2 })).toBe(false);
		expect(await auth.oauth.grants.revoke(id, { id: 1 })).toBe(true);
		await expectEnded(second);
		const { token } = (await library(panel, first.access_token)).body;
		expect(await auth.tokens.revoke(token.id, { id: 2 })).toBe(false);
		expect(await auth.tokens.revoke(token.id)).toBe(true);
		await expectEnded(first);
	});

	it('needs the option', async () => {
		panel = await startOAuthPanel({ auth: { oauthServer: undefined } });
		await expect(panel.panel.auth().oauth.grants.list({ id: 1 })).rejects.toThrow(/oauthServer/);
		expect((await (await panel.browser()).get('/auth/connected-apps')).status).not.toBe(200);
		expect((await fetch(panel.url('/.well-known/oauth-authorization-server'))).status).toBe(404);
	});
});

describe('signing a user out', () => {
	it('ends the apps with every token', async () => {
		panel = await startOAuthPanel();
		const auth = panel.panel.auth();
		const mine = (await connect(panel)).tokens;
		const theirs = (await connect(panel, 2)).tokens;
		expect(await auth.revokeSessions({ id: 1 })).toMatchObject({ connectedApps: 1 });
		await expectEnded(mine);
		expect((await library(panel, theirs.access_token)).status).toBe(200);
		expect(panel.events.at(-2)).toMatchObject(['oauth_grant_revoked', { reason: 'signed_out', userId: '1' }]);
		await auth.forgetUser({ id: 2 });
		await expectEnded(theirs);
	});

	it('keeps them when only sessions end', async () => {
		panel = await startOAuthPanel();
		const { tokens, browser } = await connect(panel);
		expect(await panel.panel.auth().revokeSessions({ id: 1 }, { tokens: false })).toMatchObject({
			connectedApps: 0,
		});
		expect((await library(panel, tokens.access_token)).status).toBe(200);
		await browser.actingAs({ id: 1 }, { guard: 'web' });
		await browser.post('/auth/logout', { guard: 'web', everywhere: true });
		expect((await refresh(panel, tokens.refresh_token)).status).toBe(200);
	});

	it('refuses a user who is gone or may not sign in any more', async () => {
		let blocked = false;
		const users = memoryUsers([ALICE, BOB], { canSignIn: () => !blocked });
		panel = await startOAuthPanel({ auth: { users: { admins: users } } });
		const { tokens } = await connect(panel);
		blocked = true;
		expect((await library(panel, tokens.access_token)).status).toBe(401);
		expect((await refresh(panel, tokens.refresh_token)).body.error).toBe('invalid_grant');
		expect(panel.events.at(-1)).toMatchObject(['oauth_grant_revoked', { reason: 'user_refused' }]);
		blocked = false;
		await expectEnded(tokens);
	});
});

describe('/oauth/revoke', () => {
	it('takes either token, and says 200 whatever it gets', async () => {
		panel = await startOAuthPanel();
		const { tokens } = await connect(panel);
		for (const params of [
			{ token: 'nonsense' },
			{ token: tokens.access_token, client_id: 'viewer' },
			{ token: tokens.access_token.replace(/.$/, tokens.access_token.endsWith('a') ? 'b' : 'a') },
		]) {
			expect((await post(panel, '/oauth/revoke', params)).status).toBe(200);
		}
		expect((await library(panel, tokens.access_token)).status).toBe(200);
		expect((await post(panel, '/oauth/revoke', {})).body.error).toBe('invalid_request');
		await post(panel, '/oauth/revoke', { token: tokens.access_token, token_type_hint: 'refresh_token' });
		await expectEnded(tokens);
	});
});

describe('limits and rotation', () => {
	it('signs out the app that was unused for longest, over 20 per user', async () => {
		panel = await startOAuthPanel();
		const connected: any[] = [];
		vi.useFakeTimers({ toFake: ['Date'] });
		for (let i = 0; i < 20; i++) {
			connected.push((await connect(panel)).tokens);
			vi.setSystemTime(Date.now() + 61_000);
		}
		expect((await library(panel, connected[0].access_token)).status).toBe(200); // used just now
		const last = (await connect(panel)).tokens;
		expect((await panel.panel.auth().oauth.grants.list({ id: 1 })).length).toBe(20);
		await expectEnded(connected[1]);
		for (const tokens of [connected[0], connected[2], last]) {
			expect((await refresh(panel, tokens.refresh_token)).status).toBe(200);
		}
		expect(panel.events.at(-1)).toMatchObject(['oauth_grant_revoked', { reason: 'too_many' }]);
	});

	it('goes on under a new secret while the old one is still there', async () => {
		panel = await startOAuthPanel({ auth: { secret: OLD_SECRET } });
		const { tokens } = await connect(panel);
		const { grants, store } = panel;
		await panel.stop();
		panel = await startOAuthPanel({
			auth: { secret: [SECRET, OLD_SECRET], store, oauthServer: oauthServer({ ...OPTIONS, store: grants }) },
		});
		expect((await library(panel, tokens.access_token)).status).toBe(200);
		const next = await refresh(panel, tokens.refresh_token);
		expect(next.status).toBe(200);
		await panel.stop();
		panel = await startOAuthPanel({
			auth: { secret: SECRET, store, oauthServer: oauthServer({ ...OPTIONS, store: grants }) },
		});
		expect((await library(panel, tokens.access_token)).status).toBe(401);
		expect((await refresh(panel, next.body.refresh_token)).status).toBe(200);
	});

	it('refuses the tokens of a client or a scope that was taken out of the configuration', async () => {
		panel = await startOAuthPanel();
		const { tokens } = await connect(panel);
		const { grants, store } = panel;
		const restart = async (clients: any[]) => {
			await panel.stop();
			panel = await startOAuthPanel({
				auth: { store, oauthServer: oauthServer({ ...OPTIONS, clients, store: grants }) },
			});
		};
		await restart([{ ...OPTIONS.clients[0], scopes: ['library:write'] }]);
		expect((await library(panel, tokens.access_token)).status).toBe(403);
		await restart([OPTIONS.clients[1]]);
		expect((await library(panel, tokens.access_token)).status).toBe(401);
		expect((await refresh(panel, tokens.refresh_token)).body.error).toBe('invalid_client');
		expect(await panel.panel.auth().oauth.grants.list({ id: 1 })).toEqual([]);
	});
});

describe('personal access tokens', () => {
	it('stay apart: not of the reserved guard, and the others work as before', async () => {
		panel = await startOAuthPanel();
		const { tokens } = panel.panel.auth();
		await expect(tokens.create({ guard: 'app', user: { id: 1 }, name: 'x', expiresIn: '1d' })).rejects.toThrow(
			/oauthServer/,
		);
		// The only other token guard is still the default
		const personal = await tokens.create({
			user: { id: 1 },
			name: 'CI',
			abilities: ['library:read'],
			expiresIn: '1d',
		});
		expect((await library(panel, personal.plainText)).status).toBe(200);
		const connected = (await connect(panel)).tokens;
		expect(await tokens.list({ id: 1 })).toHaveLength(1);
		expect((await library(panel, connected.access_token)).status).toBe(200);
	});

	it('cannot be made with an app token: they would outlive the app', async () => {
		panel = await startOAuthPanel({
			auth: { freshAuth: { require: { 'tokens.create': false } } },
			configure: p =>
				void p.route('post', '/api/mint', { guard: ['app', 'api'] }, async (req, reply) => {
					const { id } = await p.auth().tokens.create({ guard: 'api', req, name: 'mine', expiresIn: '90d' });
					reply.json({ id });
				}),
		});
		const mint = async (token: string) =>
			(await panel.client().withToken(token).post('/api/mint', {}, { root: true })).status;
		expect(await mint((await connect(panel)).tokens.access_token)).toBe(403);
		const personal = await panel.panel.auth().tokens.create({ user: { id: 1 }, name: 'x', expiresIn: '1d' });
		expect(await mint(personal.plainText)).toBe(200);
	});

	it('a row of the reserved guard from before works no more', async () => {
		panel = await startOAuthPanel();
		const created = await panel.panel.auth().tokens.create({
			guard: 'api',
			user: { id: 1 },
			name: 'old',
			abilities: ['library:read'],
			expiresIn: '1d',
		});
		const row = (await panel.store.tokens.find(created.id))!;
		await panel.store.tokens.delete(row.id);
		await panel.store.tokens.create({ ...row, guard: 'app' });
		expect((await library(panel, created.plainText)).status).toBe(401);
	});
});

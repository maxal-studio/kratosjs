import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestClient, type TestClient } from '../src/http/testing';
import { oauth, password, type OAuthProfile } from '../src';
import { ALICE, startAuthPanel } from './authPanel';
import { ENDPOINTS, stubProvider, type StubProvider } from './oauthStub';

/**
 * `oauth.github()` (Gamnoid #3, #16): signs in by GitHub's numeric id through a stored identity
 * (never by email), with PKCE; a new identity goes to `onNewIdentity` with the verified email
 * (the primary one first, never an unverified one: the 4.x `githubVerifiedEmail` rule, now on
 * `oauth.github()`); `link: 'verifiedEmail'` is refused (GitHub is not OIDC).
 */
let stub: StubProvider;
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
const profiles: OAuthProfile[] = [];
let createUser = false;

beforeAll(async () => {
	stub = stubProvider();
	ctx = await startAuthPanel({
		auth: {
			methods: [
				password({ cost: 4 }),
				oauth.github({
					clientId: 'gh-id',
					clientSecret: 'gh-secret',
					endpoints: {
						authorize: ENDPOINTS.authorize,
						token: ENDPOINTS.token,
						user: ENDPOINTS.user,
						emails: ENDPOINTS.emails,
					},
					fetch: stub.fetch,
					onNewIdentity: async profile => {
						profiles.push(profile);
						if (!createUser) return null;
						ctx.admins.add({ id: 7, email: profile.email! });
						return ctx.admins.get(7);
					},
				}),
			],
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

afterEach(async () => {
	profiles.length = 0;
	createUser = false;
	stub.github.emails = [{ email: 'octo@example.com', primary: true, verified: true }];
	for (const id of ['1', '7']) await ctx.store.identities.deleteForUser('admins', id);
	ctx.admins.remove(7);
});

async function roundTrip(client: TestClient) {
	await client.csrfToken();
	const started = await client.post<{ url: string }>('/auth/oauth/github/start', { redirect: '/admin' });
	expect(started.status).toBe(200);
	const { code, state } = stub.approve(started.body.url);
	const res = await client.get('/auth/oauth/github/callback', { query: { code, state } });
	return { started, res, location: new URL(res.headers.get('location') ?? '', 'http://localhost') };
}

describe('oauth.github()', () => {
	it("refuses link: 'verifiedEmail' (GitHub is not OIDC)", () => {
		expect(() => oauth.github({ clientId: 'a', clientSecret: 'b', link: 'verifiedEmail' as any })).toThrow(
			/verifiedEmail/,
		);
	});

	it('uses PKCE S256 and the user:email scope', async () => {
		const client = createTestClient(ctx.panel);
		const { started } = await roundTrip(client);
		const params = new URL(started.body.url).searchParams;
		expect(params.get('code_challenge_method')).toBe('S256');
		expect(params.get('scope')).toContain('user:email');
		expect(stub.lastTokenRequest?.code_verifier).toBeDefined();
	});

	it('signs in by numeric id through a stored identity', async () => {
		await ctx.store.identities.create({
			userSource: 'admins',
			provider: 'github',
			subject: '4242',
			userId: '1',
			emailAtLink: null,
			createdAt: new Date(),
		});
		const client = createTestClient(ctx.panel);
		const { location } = await roundTrip(client);
		expect(location.searchParams.get('kratos_auth_error')).toBeNull();
		expect((await client.get<{ user: { id: string } }>('/auth/me')).body.user.id).toBe('1');
	});

	it('never links an existing account by email (link by id only)', async () => {
		stub.github.emails = [{ email: ALICE.email, primary: true, verified: true }];
		const client = createTestClient(ctx.panel);
		const { location } = await roundTrip(client);
		expect(location.searchParams.get('kratos_auth_error')).toBe('identity_not_linked');
		expect((await client.get('/auth/me')).status).toBe(401);
	});

	it('gives onNewIdentity the verified address, the primary one first, never an unverified one', async () => {
		stub.github.emails = [
			{ email: 'victim@example.com', primary: true, verified: false },
			{ email: 'mallory@example.com', primary: false, verified: true },
		];
		await roundTrip(createTestClient(ctx.panel));
		expect(profiles.map(p => [p.subject, p.email, p.emailVerified])).toEqual([
			['4242', 'mallory@example.com', true],
		]);

		profiles.length = 0;
		stub.github.emails = [
			{ email: 'second@example.com', primary: false, verified: true },
			{ email: 'octo@example.com', primary: true, verified: true },
		];
		await roundTrip(createTestClient(ctx.panel));
		expect(profiles[0].email).toBe('octo@example.com');
	});

	it('refuses the sign-in when no address is verified (onNewIdentity is not asked)', async () => {
		stub.github.emails = [{ email: 'victim@example.com', primary: true, verified: false }];
		const { location } = await roundTrip(createTestClient(ctx.panel));
		expect(location.searchParams.get('kratos_auth_error')).toBe('email_not_verified');
		expect(profiles).toEqual([]);
	});

	it('creates the user through onNewIdentity and stores the identity by id', async () => {
		createUser = true;
		const client = createTestClient(ctx.panel);
		const { location } = await roundTrip(client);
		expect(location.searchParams.get('kratos_auth_error')).toBeNull();
		expect((await client.get<{ user: { id: string } }>('/auth/me')).body.user.id).toBe('7');
		expect(await ctx.store.identities.find('admins', 'github', '4242')).toMatchObject({
			userId: '7',
			emailAtLink: 'octo@example.com',
		});
		// Next time the identity signs in without onNewIdentity
		createUser = false;
		const again = createTestClient(ctx.panel);
		await roundTrip(again);
		expect(profiles).toHaveLength(1);
		expect((await again.get<{ user: { id: string } }>('/auth/me')).body.user.id).toBe('7');
	});

	it('is an oauth button on /auth/providers', async () => {
		const res = await createTestClient(ctx.panel).get<{ providers: Array<{ name: string; type: string }> }>(
			'/auth/providers',
		);
		expect(res.body.providers.find(p => p.name === 'github')).toMatchObject({ type: 'oauth', icon: 'Github' });
	});
});

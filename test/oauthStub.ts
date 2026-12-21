import { createHash, createHmac, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

/**
 * A stub OAuth/OIDC provider for tests: no network. `fetch` answers the token, JWKS, userinfo
 * and GitHub API endpoints; ID tokens are signed with a local RSA key whose public JWK the
 * stub JWKS serves. Pass `fetch: stub.fetch` to `oauth.google()` / `oauth.github()`.
 */
export const GOOGLE_ISSUER = 'https://accounts.google.com';
export const ENDPOINTS = {
	authorize: 'https://stub.example/authorize',
	token: 'https://stub.example/token',
	jwks: 'https://stub.example/jwks',
	user: 'https://stub.example/user',
	emails: 'https://stub.example/user/emails',
};

export interface StubKey {
	kid: string;
	privateKey: KeyObject;
	jwk: Record<string, unknown>;
}

export function makeKey(kid: string): StubKey {
	const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
	const jwk = { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid, alg: 'RS256', use: 'sig' };
	return { kid, privateKey, jwk };
}

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A JWT signed RS256 with `key` (or with `alg` none / HS256 for the refusal tests). */
export function signJwt(
	claims: Record<string, unknown>,
	key: StubKey,
	options: { alg?: 'RS256' | 'none' | 'HS256'; kid?: string } = {},
): string {
	const alg = options.alg ?? 'RS256';
	const header = { alg, typ: 'JWT', kid: options.kid ?? key.kid };
	const input = `${b64(header)}.${b64(claims)}`;
	if (alg === 'none') return `${input}.`;
	if (alg === 'HS256') return `${input}.${createHmac('sha256', 'client-secret').update(input).digest('base64url')}`;
	return `${input}.${sign('RSA-SHA256', Buffer.from(input), key.privateKey).toString('base64url')}`;
}

export interface StubProvider {
	fetch: typeof fetch;
	keys: StubKey[];
	calls: string[];
	/** What the next token answer's ID token claims are, given the authorize request's params. */
	idClaims: (params: { nonce: string; clientId: string }) => Record<string, unknown>;
	/** Overrides of how the ID token is signed. */
	idSign: { alg?: 'RS256' | 'none' | 'HS256'; kid?: string; key?: StubKey };
	jwksCacheControl: string;
	github: { user: Record<string, unknown>; emails: unknown[] };
	/** The last token request's form fields. */
	lastTokenRequest?: Record<string, string>;
	/** Authorization requests seen, by state: their nonce and PKCE challenge. */
	authorizations: Map<string, { nonce: string; challenge: string; clientId: string }>;
	/** Pretend the user went to `url` (the authorize URL) and approved: the `code` to send back. */
	approve(url: string): { code: string; state: string };
}

export function stubProvider(): StubProvider {
	const keys = [makeKey('key-1')];
	const codes = new Map<string, string>(); // code -> state
	const stub: StubProvider = {
		keys,
		calls: [],
		idSign: {},
		jwksCacheControl: 'public, max-age=3600',
		github: {
			user: { id: 4242, login: 'octo', name: 'Octo Cat', avatar_url: 'https://avatars.example/octo' },
			emails: [{ email: 'octo@example.com', primary: true, verified: true }],
		},
		authorizations: new Map(),
		idClaims: ({ nonce, clientId }) => ({
			iss: GOOGLE_ISSUER,
			aud: clientId,
			sub: 'google-sub-1',
			email: 'player@example.com',
			email_verified: true,
			nonce,
			iat: Math.floor(Date.now() / 1000),
			exp: Math.floor(Date.now() / 1000) + 3600,
			auth_time: Math.floor(Date.now() / 1000),
		}),
		approve(url: string) {
			const params = new URL(url).searchParams;
			const state = params.get('state')!;
			stub.authorizations.set(state, {
				nonce: params.get('nonce') ?? '',
				challenge: params.get('code_challenge') ?? '',
				clientId: params.get('client_id') ?? '',
			});
			const code = `code-${codes.size + 1}`;
			codes.set(code, state);
			return { code, state };
		},
		fetch: (async (input: string | URL | Request, init?: RequestInit) => {
			const url = String(input instanceof Request ? input.url : input);
			stub.calls.push(url);
			const json = (body: unknown, headers: Record<string, string> = {}, status = 200) =>
				new Response(JSON.stringify(body), {
					status,
					headers: { 'content-type': 'application/json', ...headers },
				});
			if (url === ENDPOINTS.jwks) {
				return json({ keys: stub.keys.map(k => k.jwk) }, { 'cache-control': stub.jwksCacheControl });
			}
			if (url === ENDPOINTS.token) {
				const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? '')));
				stub.lastTokenRequest = form;
				const state = codes.get(form.code);
				if (!state) return json({ error: 'invalid_grant' }, {}, 400);
				codes.delete(form.code);
				const auth = stub.authorizations.get(state)!;
				const verifierHash = createHash('sha256')
					.update(form.code_verifier ?? '')
					.digest('base64url');
				if (verifierHash !== auth.challenge) return json({ error: 'invalid_grant', reason: 'pkce' }, {}, 400);
				const key = stub.idSign.key ?? keys[0];
				return json({
					access_token: 'access-token',
					token_type: 'bearer',
					id_token: signJwt(stub.idClaims({ nonce: auth.nonce, clientId: auth.clientId }), key, stub.idSign),
				});
			}
			if (url === ENDPOINTS.user) return json(stub.github.user);
			if (url === ENDPOINTS.emails) return json(stub.github.emails);
			return json({ error: 'not_found' }, {}, 404);
		}) as typeof fetch,
	};
	return stub;
}

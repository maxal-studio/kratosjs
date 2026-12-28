import { createHash, randomBytes } from 'node:crypto';
import { sessionGuard, tokenGuard, oauthServer, type AuthConfig, type OAuthServerOptions, type Panel } from '../../src';
import { MemoryOAuthServerStore, type TestClient } from '../../src/http/testing';
import type { AuthEventMap } from '../../src';
import { startAuthPanel } from '../authPanel';

export const CALLBACK = 'http://127.0.0.1:49152/callback';

export const OPTIONS: OAuthServerOptions = {
	issuer: 'https://example.com',
	signInWith: 'web',
	issue: 'app',
	loginPath: '/login',
	scopes: { 'library:read': 'See your library', 'library:write': 'Change your library' },
	clients: [
		{
			id: 'launcher',
			name: 'Example <Launcher>',
			redirectUris: ['http://127.0.0.1/callback', 'http://[::1]/callback', 'com.example.launcher:/callback'],
			scopes: ['library:read', 'library:write'],
		},
		{ id: 'viewer', name: 'Viewer', redirectUris: ['https://viewer.example/cb?a=1'], scopes: ['library:read'] },
	],
};

export function pkce() {
	const verifier = randomBytes(32).toString('base64url');
	return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export async function startOAuthPanel(
	options: {
		oauth?: Partial<OAuthServerOptions>;
		auth?: Partial<AuthConfig>;
		configure?: (panel: Panel) => void;
		grantable?: (user: any) => string[] | '*';
	} = {},
) {
	const grants = new MemoryOAuthServerStore();
	const events: Array<{ [E in keyof AuthEventMap]: [E, AuthEventMap[E]] }[keyof AuthEventMap]> = [];
	const started = await startAuthPanel({
		auth: {
			guards: {
				admin: sessionGuard({ users: 'admins' }),
				web: sessionGuard({ users: 'admins' }),
				app: tokenGuard({ users: 'admins', ...(options.grantable ? { grantable: options.grantable } : {}) }),
				api: tokenGuard({ users: 'admins' }),
			},
			oauthServer: oauthServer({ ...OPTIONS, store: grants, ...options.oauth }),
			...options.auth,
		},
		configure: panel => {
			panel.route('get', '/api/library', { guard: ['app', 'api'], abilities: ['library:read'] }, (req, reply) =>
				reply.json({ user: req.auth!.user.id, token: req.auth!.token }),
			);
			for (const event of [
				'oauth_authorized',
				'oauth_denied',
				'oauth_grant_revoked',
				'session_revoked',
				'token_revoked',
			] as const) {
				panel.auth().on(event, payload => void events.push([event, payload] as any));
			}
			options.configure?.(panel);
		},
	});
	const browser = async (id: number | string = 1, guard = 'web') =>
		started.client().actingAs({ id }, { guard }) as Promise<TestClient>;
	return { ...started, grants, events, browser };
}
export type OAuthPanel = Awaited<ReturnType<typeof startOAuthPanel>>;

export function authorizeQuery(challenge: string, overrides: Record<string, string | undefined> = {}): string {
	const params = {
		response_type: 'code',
		client_id: 'launcher',
		redirect_uri: CALLBACK,
		scope: 'library:read library:write',
		state: 'xyz',
		code_challenge: challenge,
		code_challenge_method: 'S256',
		...overrides,
	};
	const entries = Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined);
	return `/oauth/authorize?${new URLSearchParams(entries)}`;
}

export const html = { root: true, headers: { Accept: 'text/html' } } as const;

/** The hidden fields of the page. */
export function fieldsOf(page: string): Record<string, string> {
	const decode = (text: string) =>
		text
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/&amp;/g, '&');
	return Object.fromEntries(
		[...page.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)">/g)].map(match => [
			decode(match[1]),
			decode(match[2]),
		]),
	);
}

/** Answer the consent page. Returns where the browser goes. */
export async function decide(client: TestClient, url: string, decision = 'allow') {
	const page = await client.get<string>(url, html);
	if (page.status !== 200) throw new Error(`no page: ${page.status} ${page.headers.get('location')}`);
	const fields = { ...fieldsOf(page.body), decision };
	return client.post<string>('/oauth/authorize', fields, { ...html, form: true, csrf: false });
}

export const answerOf = (response: { headers: Headers }): URLSearchParams =>
	new URL(response.headers.get('location')!).searchParams;

export async function post(
	panel: { url: (path: string) => string },
	path: string,
	params: Record<string, string> | URLSearchParams | string,
	headers: Record<string, string> = {},
) {
	const response = await fetch(panel.url(path), {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
		body: typeof params === 'string' ? params : new URLSearchParams(params).toString(),
	});
	return { status: response.status, headers: response.headers, body: (await response.json()) as any };
}

export async function connect(panel: OAuthPanel, id: number | string = 1, overrides: Record<string, string> = {}) {
	const { verifier, challenge } = pkce();
	const browser = await panel.browser(id);
	const approved = await decide(browser, authorizeQuery(challenge, overrides));
	const code = answerOf(approved).get('code')!;
	const exchange = {
		grant_type: 'authorization_code',
		client_id: overrides.client_id ?? 'launcher',
		redirect_uri: overrides.redirect_uri ?? CALLBACK,
		code,
		code_verifier: verifier,
	};
	const tokens = await post(panel, '/oauth/token', exchange);
	return { browser, code, verifier, exchange, tokens: tokens.body, status: tokens.status };
}

export const refresh = (panel: OAuthPanel, token: string, extra: Record<string, string> = {}) =>
	post(panel, '/oauth/token', {
		grant_type: 'refresh_token',
		client_id: 'launcher',
		refresh_token: token,
		...extra,
	});

export const library = async (panel: OAuthPanel, token: string) => {
	const response = await fetch(panel.url('/api/library'), { headers: { Authorization: `Bearer ${token}` } });
	return { status: response.status, body: (await response.json()) as any };
};

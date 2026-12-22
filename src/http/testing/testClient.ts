import type { Panel } from '../../Panel';
import type { AuthUser } from '../../auth/types';

/** An answer read by the test client: the status, headers and parsed body. */
export interface TestResponse<T = unknown> {
	status: number;
	headers: Headers;
	/** The JSON body, the text when it is not JSON, or `undefined` when empty. */
	body: T;
	/** The raw `fetch` response (its body is already read). */
	raw: Response;
}

export interface TestRequestOptions {
	/** Extra headers (they win over the client's own). */
	headers?: Record<string, string>;
	/** Query string values, appended to the path. */
	query?: Record<string, string | number | boolean>;
	/** Treat the path as server-relative (`/hello`) instead of relative to the API base path. */
	root?: boolean;
	/** Send no `X-Kratos-CSRF` header on this write (to test the refusal). */
	csrf?: false;
	/** Send no `Origin` header (to test the refusal). */
	origin?: false;
	/** Send the body as an HTML form would (`application/x-www-form-urlencoded`). */
	form?: boolean;
}

export interface TestLoginCredentials {
	/** The sign-in method's name. Default `'password'` (`'email'`, the 4.x name, works too). */
	provider?: string;
	/** The session guard to sign into. Default: the panel guard. */
	guard?: string;
	email?: string;
	username?: string;
	password?: string;
	[key: string]: unknown;
}

/** What `login()` answers: the response, and the signed-in user with the session's CSRF token. */
export interface TestSession<T = unknown> extends TestResponse<T> {
	/** `'authenticated'`, or `'challenge'` when a challenge (two-factor) comes next. */
	status: number;
	user?: AuthUser;
	/** The challenge that comes next (answer it with `client.post('/auth/challenge', ...)`). */
	challenge?: { type: string; data?: unknown };
	/** The session's (or the pending sign-in's) CSRF token; the client sends it on writes. */
	csrfToken?: string;
}

export interface TestClient {
	/** The server's origin, e.g. `http://127.0.0.1:53211`. */
	readonly baseUrl: string;
	/** The panel API's URL: `baseUrl` + the panel's base path. */
	readonly apiUrl: string;
	/**
	 * Sign in through `POST <basePath>/auth/login` (fetching the pre-session CSRF token first);
	 * throws when the answer is not 2xx. Returns the session: the user, or the challenge.
	 */
	login(credentials: TestLoginCredentials): Promise<TestSession>;
	/**
	 * Be signed in as a user of a session guard without a password or challenges: a session
	 * row is created in the auth store and its cookie put in the jar.
	 */
	actingAs(user: { id: string | number }, options?: { guard?: string }): Promise<this>;
	/** A client that sends `Authorization: Bearer <token>` (no cookies, no CSRF token). */
	withToken(token: string): TestClient;
	/** Forget every cookie (the session included) and the CSRF token. */
	logout(): void;
	/** A cookie's value from the jar. */
	cookie(name: string): string | undefined;
	/** The CSRF token the client sends on writes (fetched when it has none). */
	csrfToken(): Promise<string>;
	request<T = unknown>(
		method: string,
		path: string,
		body?: unknown,
		options?: TestRequestOptions,
	): Promise<TestResponse<T>>;
	get<T = unknown>(path: string, options?: TestRequestOptions): Promise<TestResponse<T>>;
	post<T = unknown>(path: string, body?: unknown, options?: TestRequestOptions): Promise<TestResponse<T>>;
	put<T = unknown>(path: string, body?: unknown, options?: TestRequestOptions): Promise<TestResponse<T>>;
	patch<T = unknown>(path: string, body?: unknown, options?: TestRequestOptions): Promise<TestResponse<T>>;
	delete<T = unknown>(path: string, body?: unknown, options?: TestRequestOptions): Promise<TestResponse<T>>;
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * A client for integration tests against a started panel (`await panel.start(0)`): it keeps
 * cookies like a browser (`Secure` and `__Host-` ones too, over http), sends JSON, sets
 * `Origin` to the server and sends the session's CSRF token (`X-Kratos-CSRF`) on writes,
 * fetching it again once on a 419. Paths are relative to the panel's API base path
 * (`/authors/list`); pass `{ root: true }` for your own routes.
 *
 * ```typescript
 * import { createTestClient } from '@maxal_studio/kratosjs/testing';
 *
 * const client = createTestClient(panel);
 * await client.login({ email: 'admin@example.com', password: 'secret' });
 * const { status, body } = await client.post('/products', { name: 'Desk' });
 * const api = client.withToken(token); // Authorization: Bearer
 * ```
 */
export function createTestClient(
	panel: Panel,
	options: { baseUrl?: string; token?: string; guard?: string } = {},
): TestClient {
	const resolveBaseUrl = (): string => {
		if (options.baseUrl) return options.baseUrl.replace(/\/$/, '');
		const port = panel.getHttpAdapter()?.getPort();
		if (!port) throw new Error('createTestClient: start the panel first (await panel.start(0))');
		return `http://127.0.0.1:${port}`;
	};
	const jar = new Map<string, string>();
	let csrf: string | undefined;
	// The pending sign-in's token (a challenge step): POST /auth/challenge needs it, and a
	// signed-out answer in between (GET /auth/me's 401 carries the flow token) must not lose it
	let pendingCsrf: string | undefined;
	let guard = options.guard;

	const storeCookies = (headers: Headers): void => {
		for (const line of headers.getSetCookie()) {
			const [pair, ...attributes] = line.split(';');
			const index = pair.indexOf('=');
			if (index < 1) continue;
			const name = pair.slice(0, index).trim();
			const value = pair.slice(index + 1).trim();
			// Like a browser: a `__Host-`/`__Secure-` Set-Cookie (setting or clearing) without
			// `Secure` is ignored, and a `__Host-` one also needs `Path=/` and no `Domain`
			const attrs = attributes.map(attribute => attribute.trim().toLowerCase());
			if (name.startsWith('__Host-') || name.startsWith('__Secure-')) {
				if (!attrs.includes('secure')) continue;
				if (
					name.startsWith('__Host-') &&
					(!attrs.includes('path=/') || attrs.some(attribute => attribute.startsWith('domain=')))
				) {
					continue;
				}
			}
			const expired = attributes.some(attribute => {
				const [key, raw] = attribute.split('=').map(part => part.trim().toLowerCase());
				return (
					(key === 'max-age' && Number(raw) <= 0) || (key === 'expires' && Date.parse(raw ?? '') < Date.now())
				);
			});
			if (expired || value === '') jar.delete(name);
			else jar.set(name, value);
		}
	};

	/** Keep a CSRF token an answer carries (`/auth/login`, `/auth/challenge`, `/auth/me`, `/auth/csrf`). */
	const rememberCsrf = (body: unknown): void => {
		if (!body || typeof body !== 'object') return;
		const value =
			(body as { csrfToken?: unknown }).csrfToken ??
			(body as { details?: { csrfToken?: unknown } }).details?.csrfToken;
		if (typeof value === 'string' && value !== '') csrf = value;
		const status = (body as { status?: unknown }).status;
		if (status === 'challenge' && typeof value === 'string' && value !== '') pendingCsrf = value;
		else if (status === 'authenticated') pendingCsrf = undefined;
		const pending = (body as { pendingCsrfToken?: unknown }).pendingCsrfToken;
		if (typeof pending === 'string' && pending !== '') pendingCsrf = pending;
	};

	const send = async <T>(
		method: string,
		path: string,
		body: unknown,
		requestOptions: TestRequestOptions,
	): Promise<TestResponse<T>> => {
		const baseUrl = resolveBaseUrl();
		const prefix = requestOptions.root ? '' : panel.getBasePath();
		const url = new URL(`${baseUrl}${prefix}${path.startsWith('/') ? path : `/${path}`}`);
		for (const [key, value] of Object.entries(requestOptions.query ?? {})) url.searchParams.set(key, String(value));
		const headers: Record<string, string> = { Accept: 'application/json' };
		if (requestOptions.origin !== false) headers.Origin = baseUrl;
		if (options.token) headers.Authorization = `Bearer ${options.token}`;
		else if (jar.size > 0) headers.Cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
		let payload: string | undefined;
		if (body !== undefined) {
			if (requestOptions.form) {
				headers['Content-Type'] = 'application/x-www-form-urlencoded';
				payload = new URLSearchParams(body as Record<string, string>).toString();
			} else {
				headers['Content-Type'] = 'application/json';
				payload = JSON.stringify(body);
			}
		}
		const token = /\/auth\/challenge$/.test(url.pathname) ? (pendingCsrf ?? csrf) : csrf;
		if (!SAFE.has(method) && !options.token && requestOptions.csrf !== false && token) {
			headers['X-Kratos-CSRF'] = token;
		}
		const raw = await fetch(url, {
			method,
			headers: { ...headers, ...requestOptions.headers },
			...(payload !== undefined ? { body: payload } : {}),
			redirect: 'manual',
		});
		storeCookies(raw.headers);
		const text = await raw.text();
		let parsed: unknown = text === '' ? undefined : text;
		if (text !== '' && (raw.headers.get('content-type') ?? '').includes('json')) {
			try {
				parsed = JSON.parse(text);
			} catch {
				// keep the text
			}
		}
		if (!requestOptions.root || path.includes('/auth/')) rememberCsrf(parsed);
		return { status: raw.status, headers: raw.headers, body: parsed as T, raw };
	};

	const fetchCsrf = async (): Promise<string> => {
		const res = await send<{ csrfToken?: string }>(
			'GET',
			'/auth/csrf',
			undefined,
			guard ? { query: { guard } } : {},
		);
		if (typeof res.body?.csrfToken !== 'string') {
			throw new Error(`createTestClient: could not get a CSRF token (${res.status})`);
		}
		csrf = res.body.csrfToken;
		// No sign-in half done any more (finished, expired): forget its token
		if (typeof (res.body as { pendingCsrfToken?: unknown }).pendingCsrfToken !== 'string') pendingCsrf = undefined;
		return csrf;
	};

	const request = async <T>(
		method: string,
		path: string,
		body?: unknown,
		requestOptions: TestRequestOptions = {},
	): Promise<TestResponse<T>> => {
		const verb = method.toUpperCase();
		const wantsCsrf = !SAFE.has(verb) && !options.token && requestOptions.csrf !== false;
		if (wantsCsrf && !csrf && panel.hasAuth()) await fetchCsrf();
		const res = await send<T>(verb, path, body, requestOptions);
		// The session changed (rotated, signed out elsewhere): fetch the token again once
		if (res.status === 419 && wantsCsrf && panel.hasAuth()) {
			await fetchCsrf();
			return send<T>(verb, path, body, requestOptions);
		}
		return res;
	};

	const client: TestClient = {
		get baseUrl() {
			return resolveBaseUrl();
		},
		get apiUrl() {
			return `${resolveBaseUrl()}${panel.getBasePath()}`;
		},
		async login(credentials) {
			const { provider = 'password', guard: loginGuard, ...rest } = credentials;
			guard = loginGuard;
			csrf = undefined;
			pendingCsrf = undefined;
			await fetchCsrf();
			const res = await send<Record<string, unknown>>(
				'POST',
				'/auth/login',
				{ provider, ...(loginGuard ? { guard: loginGuard } : {}), ...rest },
				{},
			);
			if (res.status < 200 || res.status >= 300) {
				const message = (res.body as { message?: string } | undefined)?.message ?? '';
				throw new Error(`Sign-in failed (${res.status})${message ? `: ${message}` : ''}`);
			}
			const body = res.body ?? {};
			return {
				...res,
				...(body.user ? { user: body.user as AuthUser } : {}),
				...(body.challenge ? { challenge: body.challenge as { type: string; data?: unknown } } : {}),
				...(typeof body.csrfToken === 'string' ? { csrfToken: body.csrfToken } : {}),
			};
		},
		async actingAs(user, actingOptions = {}) {
			const auth = panel.auth();
			const name = actingOptions.guard ?? guard ?? auth.getPanelGuard();
			guard = name;
			const session = await auth.createSessionFor(name, user.id, {
				secure: resolveBaseUrl().startsWith('https:'),
			});
			jar.set(session.cookieName, session.value);
			csrf = session.csrfToken;
			pendingCsrf = undefined;
			return this as never;
		},
		withToken(token) {
			return createTestClient(panel, { ...options, token });
		},
		logout() {
			jar.clear();
			csrf = undefined;
			pendingCsrf = undefined;
		},
		cookie: name => jar.get(name),
		csrfToken: async () => csrf ?? fetchCsrf(),
		request,
		get: (path, requestOptions) => request('GET', path, undefined, requestOptions),
		post: (path, body, requestOptions) => request('POST', path, body ?? {}, requestOptions),
		put: (path, body, requestOptions) => request('PUT', path, body ?? {}, requestOptions),
		patch: (path, body, requestOptions) => request('PATCH', path, body ?? {}, requestOptions),
		delete: (path, body, requestOptions) => request('DELETE', path, body, requestOptions),
	};
	return client;
}

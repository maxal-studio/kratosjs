import type { Panel } from '../../Panel';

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
}

export interface TestLoginCredentials {
	/** The auth provider's name. Default `'email'`. */
	provider?: string;
	email?: string;
	username?: string;
	password?: string;
	[key: string]: unknown;
}

export interface TestClient {
	/** The server's origin, e.g. `http://127.0.0.1:53211`. */
	readonly baseUrl: string;
	/** The panel API's URL: `baseUrl` + the panel's base path. */
	readonly apiUrl: string;
	/** Sign in through `POST <basePath>/auth/login`; throws when the answer is not 2xx. */
	login(credentials: TestLoginCredentials): Promise<TestResponse>;
	/** Forget every cookie (the session included). */
	logout(): void;
	/** A cookie's value from the jar. */
	cookie(name: string): string | undefined;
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

/**
 * A client for integration tests against a started panel (`await panel.start(0)`): it keeps
 * the auth cookies like a browser, sends JSON, and sets `Origin` to the server so
 * cookie-authenticated writes pass the cross-site check. Paths are relative to the panel's
 * API base path (`/authors/list`); pass `{ root: true }` for your own routes.
 *
 * ```typescript
 * import { createTestClient } from '@maxal_studio/kratosjs/testing';
 *
 * const client = createTestClient(panel);
 * await client.login({ email: 'admin@example.com', password: 'secret' });
 * const { status, body } = await client.post('/products', { name: 'Desk' });
 * ```
 */
export function createTestClient(panel: Panel, options: { baseUrl?: string } = {}): TestClient {
	const resolveBaseUrl = (): string => {
		if (options.baseUrl) return options.baseUrl.replace(/\/$/, '');
		const port = panel.getHttpAdapter()?.getPort();
		if (!port) throw new Error('createTestClient: start the panel first (await panel.start(0))');
		return `http://127.0.0.1:${port}`;
	};
	const jar = new Map<string, string>();

	const storeCookies = (headers: Headers): void => {
		for (const line of headers.getSetCookie()) {
			const [pair, ...attributes] = line.split(';');
			const index = pair.indexOf('=');
			if (index < 1) continue;
			const name = pair.slice(0, index).trim();
			const value = pair.slice(index + 1).trim();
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

	const request = async <T>(
		method: string,
		path: string,
		body?: unknown,
		requestOptions: TestRequestOptions = {},
	): Promise<TestResponse<T>> => {
		const baseUrl = resolveBaseUrl();
		const prefix = requestOptions.root ? '' : panel.getBasePath();
		const url = new URL(`${baseUrl}${prefix}${path.startsWith('/') ? path : `/${path}`}`);
		for (const [key, value] of Object.entries(requestOptions.query ?? {})) url.searchParams.set(key, String(value));
		const headers: Record<string, string> = { Accept: 'application/json', Origin: baseUrl };
		if (jar.size > 0) headers.Cookie = [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
		if (body !== undefined) headers['Content-Type'] = 'application/json';
		const raw = await fetch(url, {
			method: method.toUpperCase(),
			headers: { ...headers, ...requestOptions.headers },
			...(body !== undefined ? { body: JSON.stringify(body) } : {}),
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
		return { status: raw.status, headers: raw.headers, body: parsed as T, raw };
	};

	return {
		get baseUrl() {
			return resolveBaseUrl();
		},
		get apiUrl() {
			return `${resolveBaseUrl()}${panel.getBasePath()}`;
		},
		async login(credentials) {
			const { provider = 'email', ...rest } = credentials;
			const res = await request('POST', '/auth/login', { provider, ...rest });
			if (res.status < 200 || res.status >= 300) {
				const message = (res.body as { message?: string } | undefined)?.message ?? '';
				throw new Error(`Sign-in failed (${res.status})${message ? `: ${message}` : ''}`);
			}
			return res;
		},
		logout() {
			jar.clear();
		},
		cookie: name => jar.get(name),
		request,
		get: (path, requestOptions) => request('GET', path, undefined, requestOptions),
		post: (path, body, requestOptions) => request('POST', path, body ?? {}, requestOptions),
		put: (path, body, requestOptions) => request('PUT', path, body ?? {}, requestOptions),
		patch: (path, body, requestOptions) => request('PATCH', path, body ?? {}, requestOptions),
		delete: (path, body, requestOptions) => request('DELETE', path, body, requestOptions),
	};
}

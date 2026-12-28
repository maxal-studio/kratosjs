import type { PageComponent, PageResolver } from './pageResolver';
import type { ViewPage } from './protocol';
import {
	CSRF_HEADER,
	VIEW_COMPONENT_HEADER,
	VIEW_HEADER,
	VIEW_LOCATION_HEADER,
	VIEW_ONLY_HEADER,
	VIEW_EXCEPT_HEADER,
	VIEW_VERSION_HEADER,
} from './protocol';

export type RouterEvent = 'start' | 'finish' | 'error';

export interface VisitOptions {
	data?: Record<string, unknown>;
	only?: string[];
	except?: string[];
	headers?: Record<string, string>;
	replace?: boolean;
	preserveScroll?: boolean;
	/** Called with the server's `{ field: message }` bag on a 422 validation response. */
	onError?: (errors: Record<string, string>) => void;
}

interface RouterState {
	Component: PageComponent;
	page: ViewPage;
}

type Listener = (state: RouterState) => void;

/** Load a URL as a document. With a #hash on the page the browser already shows, assigning it only scrolls. */
function loadDocument(url: string): void {
	const { origin, pathname, search } = window.location;
	const next = new URL(url, origin);
	if (next.hash && next.origin === origin && next.pathname === pathname && next.search === search) {
		window.history.replaceState(window.history.state, '', next.href);
		window.location.reload();
		return;
	}
	window.location.href = url;
}

/** decodeURIComponent that keeps the raw text when it is not valid percent-encoding. */
function safeDecode(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

/** Whether a URL (relative or absolute) points to another origin than the page's. */
function isCrossOrigin(url: string): boolean {
	if (typeof window === 'undefined') return false;
	try {
		return new URL(url, window.location.href).origin !== window.location.origin;
	} catch {
		return false;
	}
}

/** pathname + search of the browser's address (without the #hash). */
function locationKey(): string {
	return window.location.pathname + window.location.search;
}

/** Whether two URLs name the same path + query (relative or absolute). */
function sameUrl(a: string, b: string): boolean {
	const base = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
	const ua = new URL(a, base);
	const ub = new URL(b, base);
	return ua.pathname === ub.pathname && ua.search === ub.search;
}

/** The client router (one instance, {@link router}, per page). @internal */
export class Router {
	private resolver?: PageResolver;
	private state?: RouterState;
	private listeners = new Set<Listener>();
	private events: Record<RouterEvent, Set<(...args: any[]) => void>> = {
		start: new Set(),
		finish: new Set(),
		error: new Set(),
	};

	private popstateHandler?: () => void;
	/** The visit in flight; a new visit aborts it, so the last click always wins. */
	private activeVisit?: AbortController;

	/** Initialize with the hydration resolver + the SSR page/component. */
	init(resolver: PageResolver, initial: RouterState): void {
		this.resolver = resolver;
		this.state = initial;
		if (typeof window !== 'undefined') {
			// Mark the entry without touching the address: the browser already shows the
			// visitor's URL, #hash included (page.url never has the hash, and may be an
			// internal URL when the page was rendered for another path).
			window.history.replaceState({ kratosView: true }, '');
			this.currentLocation = locationKey();
			if (this.popstateHandler) window.removeEventListener('popstate', this.popstateHandler);
			this.popstateHandler = () => {
				const key = locationKey();
				// Only the #hash changed (an in-page anchor): nothing to fetch.
				if (key === this.currentLocation) return;
				void this.request('GET', key, { replace: true, preserveScroll: true });
			};
			window.addEventListener('popstate', this.popstateHandler);
		}
	}

	/** pathname + search of the page on screen (the #hash is not part of a page). */
	private currentLocation?: string;

	/** Remove the history listener (tests, or an app that unmounts its views). */
	dispose(): void {
		if (this.popstateHandler && typeof window !== 'undefined') {
			window.removeEventListener('popstate', this.popstateHandler);
		}
		this.popstateHandler = undefined;
	}

	getState(): RouterState | undefined {
		return this.state;
	}

	subscribe(listener: Listener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	on(event: RouterEvent, cb: (...args: any[]) => void): () => void {
		this.events[event].add(cb);
		return () => this.events[event].delete(cb);
	}

	visit(url: string, options: VisitOptions = {}): Promise<void> {
		return this.request('GET', url, options);
	}
	get(url: string, options?: VisitOptions): Promise<void> {
		return this.request('GET', url, options);
	}
	post(url: string, data?: Record<string, unknown>, options?: VisitOptions): Promise<void> {
		return this.request('POST', url, { ...options, data });
	}
	put(url: string, data?: Record<string, unknown>, options?: VisitOptions): Promise<void> {
		return this.request('PUT', url, { ...options, data });
	}
	patch(url: string, data?: Record<string, unknown>, options?: VisitOptions): Promise<void> {
		return this.request('PATCH', url, { ...options, data });
	}
	delete(url: string, options?: VisitOptions): Promise<void> {
		return this.request('DELETE', url, options);
	}

	/** Re-fetch the current URL, optionally only named props (partial reload). */
	reload(options: { only?: string[]; except?: string[] } = {}): Promise<void> {
		const url = this.state?.page.url ?? window.location.pathname + window.location.search;
		return this.request('GET', url, { ...options, replace: true, preserveScroll: true });
	}

	async request(method: string, requestedUrl: string, options: VisitOptions = {}): Promise<void> {
		this.emit('start');
		// The server never sees the #hash: send the URL without it, keep it for the address.
		const hashIndex = requestedUrl.indexOf('#');
		const url = hashIndex === -1 ? requestedUrl : requestedUrl.slice(0, hashIndex);
		const hash = hashIndex === -1 ? '' : requestedUrl.slice(hashIndex);
		// Another site is not a view of this app: never send it this app's cookies or CSRF
		// token. A GET becomes a normal page load; anything else is refused.
		if (isCrossOrigin(url)) {
			if (method === 'GET' || method === 'HEAD') {
				window.location.href = requestedUrl;
				return;
			}
			throw new Error(`[kratosjs] Refusing a cross-origin ${method} view request to ${url}`);
		}
		this.activeVisit?.abort();
		const visit = new AbortController();
		this.activeVisit = visit;
		const { signal } = visit;
		try {
			const isGet = method === 'GET' || method === 'HEAD';
			const headers: Record<string, string> = {
				[VIEW_HEADER]: 'true',
				Accept: 'application/json',
				...(options.headers ?? {}),
			};
			if (this.state?.page.version) headers[VIEW_VERSION_HEADER] = this.state.page.version;
			if (this.state?.page.component) headers[VIEW_COMPONENT_HEADER] = this.state.page.component;
			if (options.only?.length) headers[VIEW_ONLY_HEADER] = options.only.join(',');
			if (options.except?.length) headers[VIEW_EXCEPT_HEADER] = options.except.join(',');
			if (!isGet) headers['Content-Type'] = 'application/json';
			const send = (csrf: unknown) =>
				fetch(url, {
					method,
					credentials: 'include',
					// The session-bound token the server shares with every page (`csrfToken`
					// prop): it rotates with the session, so always the one of the page on screen
					headers:
						!isGet && typeof csrf === 'string' && csrf !== ''
							? { ...headers, [CSRF_HEADER]: csrf }
							: headers,
					body: isGet ? undefined : JSON.stringify(options.data ?? {}),
					signal,
				});

			let res = await send(this.state?.page.props?.csrfToken);
			// Superseded by a newer visit while waiting (a late answer can still arrive).
			if (signal.aborted) return;
			// 419: the token rotated (a sign-in, a confirmation in another tab): fetch the page's
			// current token once (a partial reload of `csrfToken`) and send the write again
			if (!isGet && res.status === 419) {
				const fresh = await this.freshCsrfToken(signal);
				if (signal.aborted) return;
				if (fresh) {
					res = await send(fresh);
					if (signal.aborted) return;
				}
			}

			// A page answer is rendered whatever its status: an error page (`reply.status(404)
			// .view(...)`, `panel.errorView()`) or a form re-rendered with a 422.
			if (res.headers.get(VIEW_HEADER) !== 'true') {
				// Asset version drifted or auth redirect for an XHR request → hard navigate.
				if (res.status === 409) {
					const location = res.headers.get(VIEW_LOCATION_HEADER) ?? url;
					// The same page, as a document (a static page, a new version): keep the #anchor
					loadDocument(hash && sameUrl(location, url) ? `${location}${hash}` : location);
					return;
				}
				// Validation errors from a mutating view route.
				if (res.status === 422) {
					const body = await res.json().catch(() => ({}));
					options.onError?.(body.errors ?? {});
					this.emit('error', body.errors ?? {});
					return;
				}
				// A non-view response (e.g. a redirect landed somewhere without the header) → hard navigate.
				window.location.href = res.url || url;
				return;
			}

			const page = (await res.json()) as ViewPage;
			if (signal.aborted) return;
			// Keep the #hash only when the server answered for the URL we asked for
			// (a redirect lands on another page, where the anchor means nothing).
			const keepHash = hash && sameUrl(page.url, url);
			await this.swap(page, {
				replace: options.replace ?? !isGet,
				preserveScroll: options.preserveScroll,
				hash: keepHash ? hash : '',
				signal,
			});
			if (signal.aborted) return;
			this.emit('finish');
		} catch (error) {
			// A cancelled visit is not a failure: the newer visit reports for both.
			if (signal.aborted) return;
			this.emit('error', error);
			throw error;
		} finally {
			if (this.activeVisit === visit) this.activeVisit = undefined;
		}
	}

	/** The current `csrfToken` prop of the page on screen (a partial reload), kept in the page state. */
	private async freshCsrfToken(signal: AbortSignal): Promise<string | null> {
		const page = this.state?.page;
		const url = page?.url ?? (typeof window !== 'undefined' ? locationKey() : '/');
		try {
			const res = await fetch(url, {
				method: 'GET',
				credentials: 'include',
				headers: {
					[VIEW_HEADER]: 'true',
					Accept: 'application/json',
					[VIEW_ONLY_HEADER]: 'csrfToken',
					...(page?.component ? { [VIEW_COMPONENT_HEADER]: page.component } : {}),
				},
				signal,
			});
			if (res.headers.get(VIEW_HEADER) !== 'true') return null;
			const fresh = ((await res.json()) as ViewPage).props?.csrfToken;
			if (typeof fresh !== 'string' || fresh === '') return null;
			if (this.state)
				this.state.page = { ...this.state.page, props: { ...this.state.page.props, csrfToken: fresh } };
			return fresh;
		} catch {
			return null;
		}
	}

	private async swap(
		page: ViewPage,
		opts: { replace?: boolean; preserveScroll?: boolean; hash?: string; signal?: AbortSignal },
	): Promise<void> {
		if (!this.resolver) throw new Error('[kratosjs] Router not initialized.');
		const Component = await this.resolver.resolve(page.component);
		// Loading the page component can take a while; a newer visit may have started.
		if (opts.signal?.aborted) return;
		this.state = { Component, page };
		if (typeof document !== 'undefined') {
			// The server sets <html lang>/dir on the first load; keep them in step after that
			if (page.lang) document.documentElement.lang = page.lang;
			if (page.dir) document.documentElement.dir = page.dir;
		}
		if (typeof window !== 'undefined') {
			const method = opts.replace ? 'replaceState' : 'pushState';
			const target = `${page.url}${opts.hash ?? ''}`;
			// Don't add a history entry for the address already on screen
			const current = window.location.pathname + window.location.search + window.location.hash;
			if (method === 'replaceState' || target !== current) {
				window.history[method]({ kratosView: true }, '', target);
			}
			this.currentLocation = locationKey();
		}
		for (const listener of this.listeners) listener(this.state);
		if (typeof window !== 'undefined' && !opts.preserveScroll) {
			// After render: scroll to the #anchor if there is one, else to the top
			const anchor = opts.hash ? document.getElementById(safeDecode(opts.hash.slice(1))) : null;
			if (anchor) anchor.scrollIntoView();
			else window.scrollTo(0, 0);
		}
	}

	private emit(event: RouterEvent, ...args: any[]): void {
		for (const cb of this.events[event]) cb(...args);
	}
}

/** The singleton client router. */
export const router = new Router();

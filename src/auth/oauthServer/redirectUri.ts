/**
 * Redirect addresses (RFC 8252, RFC 9700 §4.1.3): registered ones are checked at start, a
 * requested one must be the same string. The one exception is the port of a loopback address,
 * which a desktop app picks when it starts listening.
 */

const LOOPBACK = /^http:\/\/(127\.0\.0\.1|\[::1\])(?::([1-9]\d{0,4}))?(\/[\x21-\x7E]*)?$/;
/** A scheme with a dot: the reverse domain name of the app (RFC 8252 §7.1). */
const PRIVATE_SCHEME = /^[a-z][a-z0-9+-]*(?:\.[a-z0-9+-]+)+$/;
const MAX_LENGTH = 512;

/** What is wrong with a registered redirect address, or null. @internal */
export function checkRedirectUri(uri: unknown): string | null {
	if (typeof uri !== 'string' || uri === '') return 'is not a string';
	if (uri.length > MAX_LENGTH) return `is longer than ${MAX_LENGTH} characters`;
	if (!/^[\x21-\x7E]+$/.test(uri) || uri.includes('\\')) return 'has a character that must be encoded';
	if (uri.includes('#')) return 'has a fragment (#)';
	if (uri.includes('*')) return 'has a wildcard: list every address';
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return 'is not an absolute address';
	}
	if (url.username || url.password || /^[^/]*\/\/[^/?]*@/.test(uri)) return 'has a user name in it';
	if (url.protocol === 'https:') return uri.startsWith('https://') ? null : 'must start with https://';
	if (url.protocol === 'http:') {
		if (url.hostname === 'localhost') {
			return 'uses localhost, which another program can answer for: use http://127.0.0.1 or http://[::1]';
		}
		const port = LOOPBACK.exec(uri);
		if (!port) return 'uses http: only http://127.0.0.1 and http://[::1] may';
		return Number(port[2] ?? 80) > 65535 ? 'has a port that does not exist' : null;
	}
	if (!PRIVATE_SCHEME.test(url.protocol.slice(0, -1)) || !uri.startsWith(url.protocol)) {
		return `needs a scheme that is a reversed domain name, such as com.example.app:/callback`;
	}
	return uri.length > url.protocol.length ? null : 'has no path';
}

/** Whether a client may be answered at `requested`. @internal */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
	if (requested.length > MAX_LENGTH) return false;
	if (registered.includes(requested)) return true;
	const loopback = withoutPort(requested);
	return loopback !== null && registered.some(uri => withoutPort(uri) === loopback);
}

function withoutPort(uri: string): string | null {
	const match = LOOPBACK.exec(uri);
	if (!match || Number(match[2] ?? 80) > 65535) return null;
	return `http://${match[1]}${match[3] ?? ''}`;
}

/** `uri` with the answer's parameters added. Built as text: a private scheme has no origin to parse. @internal */
export function answerUrl(uri: string, params: Record<string, string | undefined>): string {
	const query = new URLSearchParams();
	for (const [name, value] of Object.entries(params)) if (value !== undefined) query.set(name, value);
	return `${uri}${uri.includes('?') ? '&' : '?'}${query}`;
}

/**
 * What the consent page's `form-action` must allow for the answer to reach the app: browsers
 * check the redirect after the form's POST too. Chrome refuses an IPv6 address as a source.
 * @internal
 */
export function formActionSource(uri: string): string {
	const url = new URL(uri);
	if (url.hostname === '[::1]') return 'http:';
	return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : url.protocol;
}

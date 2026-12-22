import { describe, expect, it } from 'vitest';
import type { Panel } from '../src';
import { buildKratosRequest } from '../src/http/request';

// `req.host` builds absolute URLs (the OAuth callback when `redirectUri` is not set,
// relation API URLs, `reply.back()`'s base). A Host header with URL delimiters
// (`\`, `/`, `?`, `#`, `@`) could make such a URL point at another site while a check on
// its end still matched a trusted name (koa GHSA-hmmp-q352-cg4j, and the same on every
// adapter that passes the header through). The request's own Host is now held to the same
// pattern as `X-Forwarded-Host`: a malformed value leaves `req.host` undefined.
const hostOf = (host: string | undefined, headers: Record<string, string> = {}) =>
	buildKratosRequest({ method: 'GET', url: '/x', protocol: 'https', host, headers, panel: {} as Panel }).host;

describe('req.host (5.0)', () => {
	it('keeps a well-formed host, with a port or as an IPv6 literal', () => {
		expect(hostOf('admin.example.com')).toBe('admin.example.com');
		expect(hostOf('admin.example.com:8443')).toBe('admin.example.com:8443');
		expect(hostOf('[::1]:3000')).toBe('[::1]:3000');
		expect(hostOf(undefined, { host: 'admin.example.com' })).toBe('admin.example.com');
	});

	it.each([
		'evil.example\\admin.example.com',
		'evil.example/admin.example.com',
		'evil.example?.admin.example.com',
		'evil.example#admin.example.com',
		'admin.example.com@evil.example',
		'evil.example admin.example.com',
	])('leaves out a Host with URL delimiters: %s', host => {
		expect(hostOf(host)).toBeUndefined();
		expect(hostOf(undefined, { host })).toBeUndefined();
	});
});

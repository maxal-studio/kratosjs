import { describe, expect, it } from 'vitest';
import { Panel, compileTrustProxy, resolveClientIp } from '../src';

// KJS-03: req.ip behind a proxy, the same on every adapter.
describe('resolveClientIp', () => {
	it('ignores X-Forwarded-For when nothing is trusted', () => {
		expect(resolveClientIp('10.0.0.5', '203.0.113.7', compileTrustProxy(false))).toBe('10.0.0.5');
	});

	it('trusts a number of hops from the socket', () => {
		const oneHop = compileTrustProxy(1);
		expect(resolveClientIp('10.0.0.5', '203.0.113.7', oneHop)).toBe('203.0.113.7');
		// A spoofed left-most entry is not reached with one hop
		expect(resolveClientIp('10.0.0.5', '6.6.6.6, 203.0.113.7', oneHop)).toBe('203.0.113.7');
		expect(resolveClientIp('10.0.0.5', '6.6.6.6, 203.0.113.7, 10.0.0.9', compileTrustProxy(2))).toBe('203.0.113.7');
	});

	it('true trusts every hop (left-most address)', () => {
		expect(resolveClientIp('10.0.0.5', '203.0.113.7, 10.0.0.9', compileTrustProxy(true))).toBe('203.0.113.7');
	});

	it('matches addresses, CIDRs and keywords, IPv4 and IPv6', () => {
		const trust = compileTrustProxy(['10.0.0.0/8', 'loopback', '2001:db8::/32']);
		expect(resolveClientIp('10.1.2.3', '203.0.113.7', trust)).toBe('203.0.113.7');
		expect(resolveClientIp('::ffff:127.0.0.1', '203.0.113.7', trust)).toBe('203.0.113.7');
		expect(resolveClientIp('2001:db8::1', '2001:db8::2, 198.51.100.1', trust)).toBe('198.51.100.1');
		expect(resolveClientIp('192.0.2.1', '203.0.113.7', trust)).toBe('192.0.2.1'); // untrusted socket
		expect(resolveClientIp('10.0.0.1', '10.0.0.2, 10.0.0.3', compileTrustProxy('10.0.0.0/8, 172.16.0.0/12'))).toBe(
			'10.0.0.2',
		);
	});

	it('handles missing and empty headers', () => {
		expect(resolveClientIp('10.0.0.5', undefined, compileTrustProxy(true))).toBe('10.0.0.5');
		expect(resolveClientIp('10.0.0.5', ' , ', compileTrustProxy(true))).toBe('10.0.0.5');
		expect(resolveClientIp(undefined, '203.0.113.7', compileTrustProxy(true))).toBeUndefined();
	});

	it('stops at a forwarded value that is not an IP address', () => {
		const all = compileTrustProxy(true);
		const junk = 'x'.repeat(100);
		expect(resolveClientIp('10.0.0.1', `${junk}, 203.0.113.9`, all)).toBe('203.0.113.9');
		expect(resolveClientIp('10.0.0.1', junk, all)).toBe('10.0.0.1');
		expect(resolveClientIp('10.0.0.1', '203.0.113.9, <script>', compileTrustProxy(1))).toBe('10.0.0.1');
	});

	it('rejects invalid settings early', () => {
		expect(() => compileTrustProxy('not-an-ip')).toThrow(/not an IP/);
		expect(() => compileTrustProxy('10.0.0.0/40')).toThrow(/prefix/);
		expect(() => compileTrustProxy(-1)).toThrow(/whole number/);
		expect(() => Panel.make('x').http({ trustProxy: 'nope' })).toThrow(/trustProxy/);
	});
});

import { describe, expect, it } from 'vitest';
import { JwksCache } from '../src/auth/signin/oauth/jwks';
import { makeKey } from './oauthStub';

/**
 * Wave 6: the JWKS was fetched twice for one ID token when the cache had expired (or was
 * cold) and the token's `kid` was unknown: once for the expiry, once more for the unknown kid.
 * A fetch that just ran counts as the unknown kid's refetch.
 */
function counting(cacheControl: string) {
	const key = makeKey('key-1');
	let calls = 0;
	const fetchFn = (async () => {
		calls++;
		return new Response(JSON.stringify({ keys: [key.jwk] }), {
			headers: { 'content-type': 'application/json', 'cache-control': cacheControl },
		});
	}) as unknown as typeof fetch;
	return { fetchFn, calls: () => calls };
}

describe('JwksCache (wave 6)', () => {
	it('a cold cache and an unknown kid fetch the JWKS once', async () => {
		let now = 1_000_000;
		const stub = counting('max-age=60');
		const cache = new JwksCache(
			'https://stub.example/jwks',
			() => stub.fetchFn,
			() => now,
		);
		expect(await cache.key('nope')).toBeNull();
		expect(stub.calls()).toBe(1);
		now += 1000;
		expect(await cache.key('key-1')).not.toBeNull();
		expect(stub.calls()).toBe(1);
	});

	it('an expired cache and an unknown kid fetch the JWKS once', async () => {
		let now = 1_000_000;
		const stub = counting('max-age=60');
		const cache = new JwksCache(
			'https://stub.example/jwks',
			() => stub.fetchFn,
			() => now,
		);
		expect(await cache.key('key-1')).not.toBeNull();
		expect(stub.calls()).toBe(1);
		now += 61_000; // the cache expired, and a minute passed since any fetch
		expect(await cache.key('nope')).toBeNull();
		expect(stub.calls()).toBe(2);
	});

	it('an unknown kid still refetches a valid cache, at most once a minute', async () => {
		let now = 1_000_000;
		const stub = counting('max-age=3600');
		const cache = new JwksCache(
			'https://stub.example/jwks',
			() => stub.fetchFn,
			() => now,
		);
		await cache.key('key-1');
		now += 61_000;
		expect(await cache.key('nope')).toBeNull();
		expect(stub.calls()).toBe(2);
		now += 1000;
		expect(await cache.key('other')).toBeNull();
		expect(stub.calls()).toBe(2);
	});
});

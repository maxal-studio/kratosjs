import { describe, expect, it } from 'vitest';
import { Panel } from '../src';

/** Plugins derive their own keys (e.g. to encrypt data at rest) from the JWT secret. */
describe('panel.deriveKey()', () => {
	const make = (secret: string) =>
		Panel.make('test').auth({ jwt: { secret }, providers: [], getUserById: async () => null } as any);

	it('gives a stable 32-byte key per purpose, different for each purpose and secret', () => {
		const panel = make('a'.repeat(40));
		const key = panel.deriveKey('2fa-secrets');
		expect(key).toBeInstanceOf(Buffer);
		expect(key.length).toBe(32);
		expect(panel.deriveKey('2fa-secrets').equals(key)).toBe(true);
		expect(panel.deriveKey('other').equals(key)).toBe(false);
		expect(make('b'.repeat(40)).deriveKey('2fa-secrets').equals(key)).toBe(false);
	});

	it('refuses without auth (no secret to derive from) or without a purpose', () => {
		expect(() => Panel.make('test').deriveKey('x')).toThrow(/auth/);
		expect(() => make('a'.repeat(40)).deriveKey('')).toThrow();
	});
});

import { describe, expect, it } from 'vitest';
import {
	answerUrl,
	checkRedirectUri,
	formActionSource,
	redirectUriMatches,
} from '../../src/auth/oauthServer/redirectUri';

describe('registered redirect addresses', () => {
	it.each([
		'http://127.0.0.1/callback',
		'http://127.0.0.1:8080/callback',
		'http://127.0.0.1',
		'http://[::1]/callback',
		'com.example.app:/callback',
		'com.example.app://callback',
		'https://app.example/callback?x=1',
	])('takes %s', uri => expect(checkRedirectUri(uri)).toBe(null));

	it.each([
		['http://localhost/callback', /localhost/],
		['http://LOCALHOST:3000/callback', /localhost/],
		['http://example.com/callback', /only http:\/\/127/],
		['http://127.0.0.1.evil.com/callback', /only http:\/\/127/],
		['http://127.1/callback', /only http:\/\/127/],
		['http://0x7f.0.0.1/callback', /only http:\/\/127/],
		['http://127.0.0.1:99999/callback', /absolute|port/],
		['http://127.0.0.1:080/callback', /only http:\/\/127/],
		['http://user@127.0.0.1/callback', /user name/],
		['https://a:b@app.example/', /user name/],
		['https://@app.example/', /user name/],
		['https://app.example/#x', /fragment/],
		['https://*.app.example/', /wildcard/],
		['https:/app.example/', /https:\/\//],
		['https://app.example/a b', /encoded/],
		['https://app.example\\@evil.com/', /encoded/],
		['javascript:alert(1)', /reversed domain/],
		['data:text/html,x', /reversed domain/],
		['myapp:/callback', /reversed domain/],
		['Com.Example.App:/callback', /reversed domain/],
		['com.example.app:', /path/],
		['/callback', /absolute/],
		['', /string/],
		[7, /string/],
	])('refuses %s', (uri, problem) => expect(checkRedirectUri(uri)).toMatch(problem as RegExp));
});

describe('requested redirect addresses', () => {
	const registered = ['http://127.0.0.1/callback', 'http://[::1]:5000/callback', 'https://app.example/cb'];
	it.each(['http://127.0.0.1/callback', 'http://127.0.0.1:1/callback', 'http://127.0.0.1:65535/callback'])(
		'matches %s',
		uri => expect(redirectUriMatches(registered, uri)).toBe(true),
	);
	it('takes any port on ::1 too', () => {
		expect(redirectUriMatches(registered, 'http://[::1]:6000/callback')).toBe(true);
		expect(redirectUriMatches(registered, 'http://[::1]/callback')).toBe(true);
	});
	it.each([
		'http://127.0.0.1:0/callback',
		'http://127.0.0.1:65536/callback',
		'http://127.0.0.1:/callback',
		'http://127.0.0.1/callback/',
		'http://127.0.0.1/Callback',
		'http://127.0.0.1/callback?x=1',
		'http://127.0.0.1/callback#x',
		'http://127.0.0.1/%63allback',
		'http://127.0.0.1/x/../callback',
		'http://127.0.0.1.evil.com/callback',
		'http://127.0.0.1:80@evil.com/callback',
		'http://evil.com\\@127.0.0.1/callback',
		'http://localhost/callback',
		'https://127.0.0.1/callback',
		'HTTP://127.0.0.1/callback',
		'https://app.example:444/cb',
		'https://app.example/cb/',
		'https://APP.example/cb',
		'',
	])('does not match %s', uri => expect(redirectUriMatches(registered, uri)).toBe(false));
});

it('adds the answer to an address, and names it for form-action', () => {
	expect(answerUrl('com.example.app:/cb', { code: 'a b', state: undefined })).toBe('com.example.app:/cb?code=a+b');
	expect(answerUrl('https://a.example/?x=1', { code: 'c' })).toBe('https://a.example/?x=1&code=c');
	expect(formActionSource('http://127.0.0.1:5000/cb')).toBe('http://127.0.0.1:5000');
	expect(formActionSource('http://[::1]:5000/cb')).toBe('http:');
	expect(formActionSource('com.example.app:/cb')).toBe('com.example.app:');
	expect(formActionSource('https://a.example/cb')).toBe('https://a.example');
});

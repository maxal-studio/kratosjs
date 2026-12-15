import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Panel, intendedPath, safeRedirectPath, viewAuth } from '../src';
import { buildKratosRequest } from '../src/http/request';
import { InMemoryHttpAdapter } from '../src/http/testing';

// viewAuth sends a visitor to the login page with ?redirect=; the app's login handler
// sends them back with reply.intended() / intendedPath(), same-site paths only.

describe('safeRedirectPath()', () => {
	it('keeps paths on this site', () => {
		expect(safeRedirectPath('/account')).toBe('/account');
		expect(safeRedirectPath('/orders?page=2#latest')).toBe('/orders?page=2#latest');
	});

	it('refuses other origins and tricks', () => {
		for (const value of [
			'https://evil.example/x',
			'//evil.example/x',
			'/\\evil.example',
			'/\t/evil.example',
			// dot segments that normalise to //evil.example
			'/.//evil.example',
			'/x/..//evil.example',
			'/%2e%2e//evil.example',
			'javascript:alert(1)',
			'account',
			'',
			undefined,
			['/a'],
		]) {
			expect(safeRedirectPath(value)).toBeNull();
		}
	});
});

describe('intendedPath()', () => {
	const at = (url: string, body?: unknown) =>
		buildKratosRequest({
			method: 'POST',
			url,
			query: Object.fromEntries(new URL(url, 'http://x').searchParams),
			protocol: 'http',
			headers: {},
			body,
			panel: {} as Panel,
		});

	it('reads ?redirect= or a posted redirect field', () => {
		expect(intendedPath(at('/login?redirect=%2Faccount%3Ftab%3D2'))).toBe('/account?tab=2');
		expect(intendedPath(at('/login', { redirect: '/orders' }))).toBe('/orders');
	});

	it('falls back for missing or foreign targets', () => {
		expect(intendedPath(at('/login'), '/home')).toBe('/home');
		expect(intendedPath(at('/login?redirect=https%3A%2F%2Fevil.example'), '/home')).toBe('/home');
		expect(intendedPath(at('/login', { redirect: '//evil.example' }))).toBe('/');
	});
});

describe('login round trip', () => {
	let adapter: InMemoryHttpAdapter;
	let baseUrl: string;

	beforeAll(async () => {
		adapter = new InMemoryHttpAdapter();
		const panel = Panel.make('site')
			.httpAdapter(adapter)
			.adminClient(false)
			.views({ loginPath: '/auth?mode=signin' });
		panel.route('get', '/account', viewAuth(panel), (_req, reply) => reply.html('account'));
		panel.route('post', '/auth', (_req, reply) => reply.intended('/welcome'));
		// No views client in the test folder: views() would scaffold one; keep it off
		(panel as unknown as { shouldActivateViews: () => boolean }).shouldActivateViews = () => false;
		await panel.start(0);
		baseUrl = `http://127.0.0.1:${adapter.getPort()}`;
	});

	afterAll(async () => {
		await adapter.close();
	});

	it('viewAuth appends redirect to a login path that has a query', async () => {
		const res = await fetch(`${baseUrl}/account`, { redirect: 'manual' });
		expect(res.status).toBe(302);
		expect(res.headers.get('location')).toBe('/auth?mode=signin&redirect=%2Faccount');
	});

	it('reply.intended() sends the user back, or to the fallback', async () => {
		const back = await fetch(`${baseUrl}/auth?mode=signin&redirect=%2Faccount`, {
			method: 'POST',
			redirect: 'manual',
		});
		expect(back.status).toBe(303);
		expect(back.headers.get('location')).toBe('/account');

		const foreign = await fetch(`${baseUrl}/auth?redirect=%2F%2Fevil.example`, {
			method: 'POST',
			redirect: 'manual',
		});
		expect(foreign.headers.get('location')).toBe('/welcome');
	});
});

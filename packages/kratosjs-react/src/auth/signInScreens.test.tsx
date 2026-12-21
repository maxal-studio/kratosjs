import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthProvider, useAuth } from './AuthContext';
import { LoginPage } from './LoginPage';
import { FreshAuthProvider } from './FreshAuthDialog';
import { AuthChallengeRegistryProvider } from '../contexts/AuthChallengeRegistryContext';
import type { AuthChallengeProps } from './types';
import { authenticatedFetch } from '../api/authenticatedFetch';
import { clearCsrfToken, setCsrfToken } from '../api/csrf';

/**
 * G2 sign-in screens (Gamnoid #1, #3, #8): the login page renders a method's `fields`, the
 * email-code steps, OAuth buttons that POST the start route, "forgot your password" and the
 * OAuth callback's errors; a 403 `fresh_auth_required` opens the confirm dialog and the request
 * is retried once confirmed; a signed-out load continues a half-done sign-in from /auth/csrf.
 */
function json(data: unknown, status = 200) {
	return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
}

type Route = (init: RequestInit | undefined, url: string) => Response | Promise<Response>;

function makeFetch(routes: Record<string, Route>, providers: unknown[]) {
	return vi.fn(async (url: string | URL, init?: RequestInit) => {
		const u = String(url);
		for (const [needle, route] of Object.entries(routes)) if (u.includes(needle)) return route(init, u);
		if (u.includes('/auth/csrf')) return json({ csrfToken: 'pre-session' });
		if (u.includes('/auth/me')) return json({ code: 'missing_credentials', details: { csrfToken: 'pre' } }, 401);
		if (u.includes('/auth/providers')) return json({ providers });
		if (u.includes('/meta')) return json({ title: 'Test' });
		return json({}, 404);
	});
}

const bodyOf = (fetchMock: ReturnType<typeof makeFetch>, needle: string) => {
	const call = fetchMock.mock.calls.find(([url]) => String(url).includes(needle));
	return call ? JSON.parse(String(call[1]?.body ?? '{}')) : undefined;
};

const renderLogin = () =>
	render(
		<AuthProvider apiBaseUrl="/api">
			<AuthChallengeRegistryProvider customAuthChallenges={{}}>
				<LoginPage apiBaseUrl="/api" />
			</AuthChallengeRegistryProvider>
		</AuthProvider>,
	);

beforeEach(() => {
	if (!window.matchMedia) {
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false,
		})) as any;
	}
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	clearCsrfToken();
	window.history.replaceState(null, '', '/');
});

describe('LoginPage (G2)', () => {
	it("renders a custom method's button.fields and posts them", async () => {
		const fetchMock = makeFetch(
			{
				'/auth/login': () =>
					json({ status: 'authenticated', user: { id: '1', email: 'a@b.c' }, csrfToken: 's' }),
			},
			[{ name: 'pin', label: 'PIN', type: 'credentials', fields: ['email', 'pin'] }],
		);
		vi.stubGlobal('fetch', fetchMock);
		renderLogin();
		await userEvent.type(await screen.findByLabelText(/Email/), 'a@b.c');
		await userEvent.type(screen.getByLabelText(/pin/), '4242');
		expect(screen.queryByLabelText(/Password/)).toBeNull();
		await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
		await waitFor(() =>
			expect(bodyOf(fetchMock, '/auth/login')).toEqual({ provider: 'pin', email: 'a@b.c', pin: '4242' }),
		);
	});

	it('signs in with an email code: the address, then the mailed code', async () => {
		const fetchMock = makeFetch(
			{
				'/auth/email-code': () => json({ status: 'sent' }),
				'/auth/login': () =>
					json({ status: 'authenticated', user: { id: '1', email: 'a@b.c' }, csrfToken: 's' }),
			},
			[{ name: 'emailCode', label: 'Email code', type: 'email_code', fields: ['email', 'code'] }],
		);
		vi.stubGlobal('fetch', fetchMock);
		renderLogin();
		await userEvent.type(await screen.findByLabelText(/Email/), 'a@b.c');
		await userEvent.click(screen.getByRole('button', { name: 'Send me a code' }));
		await waitFor(() => expect(bodyOf(fetchMock, '/auth/email-code')).toEqual({ email: 'a@b.c' }));
		await userEvent.type(await screen.findByLabelText(/Code/), '123456');
		await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
		await waitFor(() =>
			expect(bodyOf(fetchMock, '/auth/login')).toEqual({ provider: 'emailCode', email: 'a@b.c', code: '123456' }),
		);
	});

	it('starts OAuth with a POST and goes to the URL the server answers', async () => {
		const assign = vi.fn();
		vi.stubGlobal('location', { ...window.location, assign, href: window.location.href });
		const fetchMock = makeFetch(
			{ '/auth/oauth/github/start': () => json({ url: 'https://github.example/authorize?x=1' }) },
			[
				{ name: 'password', label: 'Email', type: 'credentials' },
				{ name: 'github', label: 'GitHub', type: 'oauth' },
			],
		);
		vi.stubGlobal('fetch', fetchMock);
		renderLogin();
		await userEvent.click(await screen.findByRole('button', { name: 'GitHub' }));
		await waitFor(() => expect(assign).toHaveBeenCalledWith('https://github.example/authorize?x=1'));
		const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/auth/oauth/github/start'))!;
		expect(call[1]?.method).toBe('POST');
		expect(new Headers(call[1]?.headers).get('X-Kratos-CSRF')).toBe('pre-session');
	});

	it('never goes to an OAuth start answer that is not an http(s) URL', async () => {
		const assign = vi.fn();
		vi.stubGlobal('location', { ...window.location, assign, href: window.location.href });
		const fetchMock = makeFetch(
			{ '/auth/oauth/github/start': () => json({ url: 'javascript:alert(document.cookie)' }) },
			[
				{ name: 'password', label: 'Email', type: 'credentials' },
				{ name: 'github', label: 'GitHub', type: 'oauth' },
			],
		);
		vi.stubGlobal('fetch', fetchMock);
		renderLogin();
		await userEvent.click(await screen.findByRole('button', { name: 'GitHub' }));
		await waitFor(() =>
			expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/auth/oauth/github/start'))).toBe(true),
		);
		await new Promise(resolve => setTimeout(resolve, 50));
		expect(assign).not.toHaveBeenCalled();
	});

	it('offers "Forgot your password?" and posts the address', async () => {
		const fetchMock = makeFetch({ '/auth/password-reset': () => json({ status: 'sent' }) }, [
			{ name: 'password', label: 'Email', type: 'credentials' },
			{ name: 'passwordReset', label: 'Forgot', type: 'password_reset', fields: ['email'] },
		]);
		vi.stubGlobal('fetch', fetchMock);
		renderLogin();
		await userEvent.click(await screen.findByRole('button', { name: 'Forgot your password?' }));
		await userEvent.type(screen.getByLabelText(/Email/), 'a@b.c');
		await userEvent.click(screen.getByRole('button', { name: 'Send a reset link' }));
		await waitFor(() => expect(bodyOf(fetchMock, '/auth/password-reset')).toEqual({ email: 'a@b.c' }));
		expect(await screen.findByRole('status')).toBeTruthy();
	});

	it('sets a new password from a reset link', async () => {
		window.history.replaceState(null, '', '/admin/login?reset_token=tok123&email=a%40b.c');
		const fetchMock = makeFetch({ '/auth/password-reset/confirm': () => json({ status: 'reset' }) }, [
			{ name: 'password', label: 'Email', type: 'credentials' },
			{ name: 'passwordReset', label: 'Forgot', type: 'password_reset', fields: ['email'] },
		]);
		vi.stubGlobal('fetch', fetchMock);
		renderLogin();
		await userEvent.type(await screen.findByLabelText(/New password/), 'a-new-password');
		await userEvent.click(screen.getByRole('button', { name: 'Set the new password' }));
		await waitFor(() =>
			expect(bodyOf(fetchMock, '/auth/password-reset/confirm')).toEqual({
				email: 'a@b.c',
				token: 'tok123',
				password: 'a-new-password',
			}),
		);
		expect(window.location.search).toBe('');
	});

	it("shows the OAuth callback's ?kratos_auth_error and drops it from the address", async () => {
		window.history.replaceState(null, '', '/admin/login?kratos_auth_error=identity_not_linked');
		vi.stubGlobal('fetch', makeFetch({}, [{ name: 'password', label: 'Email', type: 'credentials' }]));
		renderLogin();
		expect(await screen.findByText('This account is not linked to a user here.')).toBeTruthy();
		expect(window.location.search).toBe('');
	});
});

function ChallengeProbe() {
	const { pendingChallenge } = useAuth();
	return (
		<div data-testid="pending">
			{pendingChallenge ? `${pendingChallenge.type}:${pendingChallenge.csrfToken}` : 'none'}
		</div>
	);
}

describe('AuthProvider (G2)', () => {
	it('continues a half-done sign-in from GET /auth/csrf (back from OAuth, or a reload)', async () => {
		window.history.replaceState(null, '', '/admin?kratos_auth=challenge');
		vi.stubGlobal(
			'fetch',
			makeFetch(
				{
					'/auth/csrf': () =>
						json({
							csrfToken: 'pre',
							pendingCsrfToken: 'pending-1',
							pendingChallenge: { type: '2fa-totp' },
						}),
				},
				[],
			),
		);
		render(
			<AuthProvider apiBaseUrl="/api">
				<ChallengeProbe />
			</AuthProvider>,
		);
		await waitFor(() => expect(screen.getByTestId('pending').textContent).toBe('2fa-totp:pending-1'));
		expect(window.location.search).toBe('');
	});
});

describe('step-up in the admin (Gamnoid #8)', () => {
	it('a 403 fresh_auth_required asks for the password, confirms, and retries the request once', async () => {
		setCsrfToken('/api', 'session-1');
		let wipes = 0;
		const fetchMock = makeFetch(
			{
				'/api/things/actions': () =>
					++wipes === 1
						? json(
								{
									code: 'fresh_auth_required',
									details: { methods: [{ name: 'password' }], within: 300 },
								},
								403,
							)
						: json({ success: true }),
				'/auth/confirm': () => json({ status: 'confirmed', method: 'password', csrfToken: 'session-2' }),
			},
			[],
		);
		vi.stubGlobal('fetch', fetchMock);
		const results: number[] = [];
		function Trigger() {
			return (
				<button
					onClick={async () => {
						const res = await authenticatedFetch(
							'/api/things/actions',
							{ method: 'POST', body: '{}' },
							'/api',
						);
						results.push(res.status);
					}}>
					wipe
				</button>
			);
		}
		render(
			<AuthChallengeRegistryProvider customAuthChallenges={{}}>
				<FreshAuthProvider apiBaseUrl="/api">
					<Trigger />
				</FreshAuthProvider>
			</AuthChallengeRegistryProvider>,
		);
		await userEvent.click(screen.getByRole('button', { name: 'wipe' }));
		await userEvent.type(await screen.findByLabelText(/Password/), 'secret');
		await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
		await waitFor(() => expect(results).toEqual([200]));
		expect(bodyOf(fetchMock, '/auth/confirm')).toEqual({ method: 'password', payload: { password: 'secret' } });
		// The retry carries the session's new CSRF token
		const retry = fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/things/actions'))[1];
		expect(new Headers(retry[1]?.headers).get('X-Kratos-CSRF')).toBe('session-2');
	});

	it("renders the challenge component of a method's challengeType (AuthChallengeProps)", async () => {
		setCsrfToken('/api', 'session-1');
		let calls = 0;
		const fetchMock = makeFetch(
			{
				'/api/danger': () =>
					++calls === 1
						? json(
								{
									code: 'fresh_auth_required',
									details: { methods: [{ name: 'totp', challengeType: '2fa-totp' }] },
								},
								403,
							)
						: json({ ok: true }),
				'/auth/confirm': () => json({ status: 'confirmed', method: 'totp', csrfToken: 'session-2' }),
			},
			[],
		);
		vi.stubGlobal('fetch', fetchMock);
		const Totp = ({ onSubmit }: AuthChallengeProps) => (
			<button onClick={() => void onSubmit({ code: '123456' }).catch(() => undefined)}>totp-submit</button>
		);
		const done: number[] = [];
		render(
			<AuthChallengeRegistryProvider customAuthChallenges={{ '2fa-totp': Totp }}>
				<FreshAuthProvider apiBaseUrl="/api">
					<button
						onClick={async () =>
							done.push(
								(await authenticatedFetch('/api/danger', { method: 'POST', body: '{}' }, '/api'))
									.status,
							)
						}>
						go
					</button>
				</FreshAuthProvider>
			</AuthChallengeRegistryProvider>,
		);
		await userEvent.click(screen.getByRole('button', { name: 'go' }));
		await userEvent.click(await screen.findByRole('button', { name: 'totp-submit' }));
		await waitFor(() => expect(done).toEqual([200]));
		expect(bodyOf(fetchMock, '/auth/confirm')).toEqual({ method: 'totp', payload: { code: '123456' } });
	});

	it('cancelling the dialog returns the 403 as is', async () => {
		setCsrfToken('/api', 'session-1');
		vi.stubGlobal(
			'fetch',
			makeFetch(
				{
					'/api/danger': () =>
						json({ code: 'fresh_auth_required', details: { methods: [{ name: 'password' }] } }, 403),
				},
				[],
			),
		);
		const done: number[] = [];
		render(
			<AuthChallengeRegistryProvider customAuthChallenges={{}}>
				<FreshAuthProvider apiBaseUrl="/api">
					<button
						onClick={async () =>
							done.push(
								(await authenticatedFetch('/api/danger', { method: 'POST', body: '{}' }, '/api'))
									.status,
							)
						}>
						go
					</button>
				</FreshAuthProvider>
			</AuthChallengeRegistryProvider>,
		);
		await userEvent.click(screen.getByRole('button', { name: 'go' }));
		await screen.findByRole('dialog');
		await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
		await waitFor(() => expect(done).toEqual([403]));
	});

	it('a redirect method (Google) sends the browser to the provider to sign in again (wave 6)', async () => {
		setCsrfToken('/api', 'session-1');
		window.history.replaceState(null, '', '/admin/users?page=2');
		const assign = vi.fn();
		vi.stubGlobal('location', { ...window.location, assign, href: window.location.href });
		const fetchMock = makeFetch(
			{
				'/api/danger': () =>
					json(
						{
							code: 'fresh_auth_required',
							details: { methods: [{ name: 'google', label: 'Sign in with Google', redirect: true }] },
						},
						403,
					),
				'/auth/confirm/start': () =>
					json({ status: 'redirect', url: 'https://accounts.example/auth?prompt=login' }),
			},
			[],
		);
		vi.stubGlobal('fetch', fetchMock);
		render(
			<AuthChallengeRegistryProvider customAuthChallenges={{}}>
				<FreshAuthProvider apiBaseUrl="/api">
					<button
						onClick={() =>
							void authenticatedFetch('/api/danger', { method: 'POST', body: '{}' }, '/api').catch(
								() => undefined,
							)
						}>
						go
					</button>
				</FreshAuthProvider>
			</AuthChallengeRegistryProvider>,
		);
		await userEvent.click(screen.getByRole('button', { name: 'go' }));
		await userEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));
		await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.example/auth?prompt=login'));
		expect(bodyOf(fetchMock, '/auth/confirm/start')).toEqual({ method: 'google', redirect: '/admin/users?page=2' });
		// Never POST /auth/confirm for it
		expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/auth/confirm'))).toBe(false);
	});
});

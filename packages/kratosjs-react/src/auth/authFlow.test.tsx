import React from 'react';
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AuthProvider, useAuth } from './AuthContext';
import { ProtectedRoute } from './ProtectedRoute';
import { useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { LoginPage } from './LoginPage';
import { AuthChallengeRegistryProvider } from '../contexts/AuthChallengeRegistryContext';
import { resolveRegistries } from '../app';
import { definePluginClient } from '../plugin';
import type { AuthChallengeProps } from './types';
import { authenticatedFetch } from '../api/authenticatedFetch';
import { clearCsrfToken } from '../api/csrf';

// Minimal fetch Response stand-in for the auth client.
function resp(data: any, ok = true, status = 200) {
	return { ok, status, json: async () => data, headers: new Headers() } as unknown as Response;
}

// 5.0 shapes: no tokens, no challengeToken; the pending sign-in lives in an HttpOnly cookie
// and the challenge answer carries that sign-in's CSRF token.
const challengeResp = {
	status: 'challenge',
	challenge: { type: '2fa-totp', data: { hint: 'authenticator' } },
	csrfToken: 'pending-token',
};
const authResp = {
	status: 'authenticated',
	user: { id: '1', email: 'alice@example.com' },
	csrfToken: 'session-token',
};
const signedOut = () =>
	resp({ message: 'Not signed in', code: 'missing_credentials', details: { csrfToken: 'pre-session' } }, false, 401);

/** Route fetch by URL; /auth/me answers "signed out" unless `me` says otherwise. */
function makeFetch(routes: {
	login?: () => Response;
	challenge?: () => Response;
	me?: () => Response;
	other?: (url: string) => Response;
}) {
	return vi.fn(async (url: string | URL, _init?: RequestInit) => {
		const u = String(url);
		if (u.includes('/auth/csrf')) return resp({ csrfToken: 'pre-session' });
		if (u.includes('/auth/login')) return (routes.login ?? (() => resp(authResp)))();
		if (u.includes('/auth/challenge')) return (routes.challenge ?? (() => resp(authResp)))();
		if (u.includes('/auth/me')) return (routes.me ?? signedOut)();
		if (u.includes('/auth/logout')) return resp({ message: 'Signed out' });
		if (u.includes('/auth/providers'))
			return resp({ providers: [{ name: 'password', label: 'Email', type: 'credentials' }] });
		if (u.includes('/meta')) return resp({ title: 'Test Panel' });
		if (routes.other) return routes.other(u);
		return resp({}, false, 404);
	});
}

/** The calls the stubbed fetch got, as `METHOD path csrf-header`. */
function callsOf(fetchMock: any): string[] {
	return fetchMock.mock.calls.map(([url, init]: [string, RequestInit | undefined]) => {
		const csrf = new Headers(init?.headers).get('X-Kratos-CSRF');
		return `${(init?.method ?? 'GET').toUpperCase()} ${String(url)} ${csrf}`;
	});
}

afterEach(() => {
	vi.unstubAllGlobals();
	clearCsrfToken();
	window.history.replaceState(null, '', '/');
});

beforeEach(() => {
	if (!window.matchMedia) {
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: false,
			media: query,
			onchange: null,
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false,
		})) as any;
	}
});

function Consumer() {
	const { user, pendingChallenge, login, verifyChallenge } = useAuth();
	return (
		<div>
			<div data-testid="user">{user ? user.email : 'none'}</div>
			<div data-testid="challenge">{pendingChallenge ? pendingChallenge.type : 'none'}</div>
			<button onClick={() => login('password', { email: 'a@b.c', password: 'x' })}>do-login</button>
			<button onClick={() => verifyChallenge({ code: '123456' })}>do-verify</button>
		</div>
	);
}

describe('AuthContext multi-step login', () => {
	it('a challenge login sets pendingChallenge and leaves the user null', async () => {
		vi.stubGlobal('fetch', makeFetch({ login: () => resp(challengeResp) }));

		render(
			<AuthProvider apiBaseUrl="/api">
				<Consumer />
			</AuthProvider>,
		);
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'));

		await userEvent.click(screen.getByText('do-login'));

		await waitFor(() => expect(screen.getByTestId('challenge').textContent).toBe('2fa-totp'));
		expect(screen.getByTestId('user').textContent).toBe('none');
	});

	it('verifying the challenge sets the user and clears pendingChallenge', async () => {
		vi.stubGlobal('fetch', makeFetch({ login: () => resp(challengeResp), challenge: () => resp(authResp) }));

		render(
			<AuthProvider apiBaseUrl="/api">
				<Consumer />
			</AuthProvider>,
		);
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'));

		await userEvent.click(screen.getByText('do-login'));
		await waitFor(() => expect(screen.getByTestId('challenge').textContent).toBe('2fa-totp'));

		await userEvent.click(screen.getByText('do-verify'));
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('alice@example.com'));
		expect(screen.getByTestId('challenge').textContent).toBe('none');
	});

	it("posts { type, payload } to /auth/challenge with the challenge's CSRF token", async () => {
		const fetchMock = makeFetch({ login: () => resp(challengeResp), challenge: () => resp(authResp) });
		vi.stubGlobal('fetch', fetchMock);
		render(
			<AuthProvider apiBaseUrl="/api">
				<Consumer />
			</AuthProvider>,
		);
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'));
		await userEvent.click(screen.getByText('do-login'));
		await waitFor(() => expect(screen.getByTestId('challenge').textContent).toBe('2fa-totp'));
		await userEvent.click(screen.getByText('do-verify'));
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('alice@example.com'));

		const [, init] = fetchMock.mock.calls.find(([url]) => String(url).includes('/auth/challenge'))!;
		expect(JSON.parse(String(init!.body))).toEqual({ type: '2fa-totp', payload: { code: '123456' } });
		expect(new Headers(init!.headers).get('X-Kratos-CSRF')).toBe('pending-token');
		expect(callsOf(fetchMock)).toContain('POST /api/auth/login pre-session');
	});
});

describe('AuthContext session (5.0 session guards)', () => {
	it('restores the session with GET /auth/me only: no refresh call', async () => {
		const fetchMock = makeFetch({
			me: () => resp({ user: { id: '1', email: 'alice@example.com' }, csrfToken: 's' }),
		});
		vi.stubGlobal('fetch', fetchMock);
		render(
			<AuthProvider apiBaseUrl="/api">
				<Consumer />
			</AuthProvider>,
		);
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('alice@example.com'));
		expect(callsOf(fetchMock)).toEqual(['GET /api/auth/me null']);
	});

	it('a 401 from the panel API signs the user out, with no refresh call', async () => {
		const fetchMock = makeFetch({
			me: () => resp({ user: { id: '1', email: 'alice@example.com' }, csrfToken: 's' }),
			other: () => resp({ message: 'Not signed in', code: 'missing_credentials' }, false, 401),
		});
		vi.stubGlobal('fetch', fetchMock);
		render(
			<AuthProvider apiBaseUrl="/api">
				<Consumer />
			</AuthProvider>,
		);
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('alice@example.com'));

		await act(async () => {
			await authenticatedFetch('/api/resources/posts', {}, '/api');
		});
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'));
		expect(callsOf(fetchMock).some(c => c.includes('/auth/refresh'))).toBe(false);
		expect(callsOf(fetchMock).filter(c => c.includes('/api/resources/posts'))).toHaveLength(1);
	});

	it("ignores a 401 of another panel's API", async () => {
		const fetchMock = makeFetch({
			me: () => resp({ user: { id: '1', email: 'alice@example.com' }, csrfToken: 's' }),
			other: () => resp({ code: 'missing_credentials' }, false, 401),
		});
		vi.stubGlobal('fetch', fetchMock);
		render(
			<AuthProvider apiBaseUrl="/api">
				<Consumer />
			</AuthProvider>,
		);
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('alice@example.com'));
		await act(async () => {
			await authenticatedFetch('/other/resources/posts', {}, '/other');
		});
		expect(screen.getByTestId('user').textContent).toBe('alice@example.com');
	});

	it("logout posts the session's CSRF token and signs out", async () => {
		const fetchMock = makeFetch({
			me: () => resp({ user: { id: '1', email: 'alice@example.com' }, csrfToken: 's-1' }),
		});
		vi.stubGlobal('fetch', fetchMock);
		function LogoutButton() {
			const { user, logout } = useAuth();
			return <button onClick={() => logout()}>{user ? user.email : 'none'}</button>;
		}
		render(
			<AuthProvider apiBaseUrl="/api">
				<LogoutButton />
			</AuthProvider>,
		);
		await userEvent.click(await screen.findByText('alice@example.com'));
		await screen.findByText('none');
		expect(callsOf(fetchMock)).toContain('POST /api/auth/logout s-1');
	});
});

describe('OAuth sign-in that needs two-factor', () => {
	it('continues the challenge from #kratos_challenge= and removes it from the address', async () => {
		vi.stubGlobal('fetch', makeFetch({ login: () => resp(challengeResp), challenge: () => resp(authResp) }));
		// The OAuth callback hands over the pending sign-in's CSRF token with the step
		const challenge = { type: '2fa-totp', data: {}, csrfToken: 'pending-oauth' };
		window.history.replaceState(
			null,
			'',
			`/admin/login?redirect=%2Fadmin%2Fposts#kratos_challenge=${encodeURIComponent(JSON.stringify(challenge))}`,
		);

		render(
			<AuthProvider apiBaseUrl="/api">
				<Consumer />
			</AuthProvider>,
		);
		await waitFor(() => expect(screen.getByTestId('challenge').textContent).toBe('2fa-totp'));
		expect(window.location.hash).toBe('');
		expect(window.location.search).toBe('?redirect=%2Fadmin%2Fposts');

		await userEvent.click(screen.getByText('do-verify'));
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('alice@example.com'));
		const sent = (fetch as any).mock.calls.find((c: any[]) => String(c[0]).includes('/auth/challenge'));
		expect(JSON.parse(sent[1].body)).toEqual({ type: '2fa-totp', payload: { code: '123456' } });
		expect(new Headers(sent[1].headers).get('X-Kratos-CSRF')).toBe('pending-oauth');
	});

	it('ignores a fragment that is not a challenge', async () => {
		vi.stubGlobal('fetch', makeFetch({ login: () => resp(challengeResp) }));
		window.history.replaceState(null, '', '/admin/login#kratos_challenge=%7B%22type%22%3A1%7D');
		render(
			<AuthProvider apiBaseUrl="/api">
				<Consumer />
			</AuthProvider>,
		);
		await waitFor(() => expect(screen.getByTestId('user').textContent).toBe('none'));
		expect(screen.getByTestId('challenge').textContent).toBe('none');
	});
});

describe('LoginPage challenge rendering', () => {
	it('renders the registered challenge component for the pending type', async () => {
		vi.stubGlobal('fetch', makeFetch({ login: () => resp(challengeResp) }));

		const TotpUI = ({ onSubmit, submitting }: AuthChallengeProps) => (
			<div>
				<div>Enter your authenticator code</div>
				<button onClick={() => onSubmit({ code: '123456' })} disabled={submitting}>
					submit-code
				</button>
			</div>
		);

		render(
			<AuthProvider apiBaseUrl="/api">
				<AuthChallengeRegistryProvider customAuthChallenges={{ '2fa-totp': TotpUI }}>
					<LoginPage apiBaseUrl="/api" />
				</AuthChallengeRegistryProvider>
			</AuthProvider>,
		);

		const email = await screen.findByPlaceholderText('you@company.com');
		await userEvent.type(email, 'a@b.c');
		await userEvent.type(screen.getByPlaceholderText('Enter your password'), 'secret');
		await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

		expect(await screen.findByText('Enter your authenticator code')).toBeTruthy();
	});

	it("passes the failed step's error code to the step, so it can tell an expired step from a wrong code", async () => {
		vi.stubGlobal(
			'fetch',
			makeFetch({
				login: () => resp(challengeResp),
				challenge: () =>
					resp({ message: 'This sign-in step has expired.', code: 'challenge_expired' }, false, 401),
			}),
		);
		const TotpUI = ({ onSubmit, error, errorCode }: AuthChallengeProps) => (
			<div>
				<button onClick={() => onSubmit({ code: '123456' })}>submit-code</button>
				{error && <p>{`${errorCode}: ${error}`}</p>}
			</div>
		);
		render(
			<AuthProvider apiBaseUrl="/api">
				<AuthChallengeRegistryProvider customAuthChallenges={{ '2fa-totp': TotpUI }}>
					<LoginPage apiBaseUrl="/api" />
				</AuthChallengeRegistryProvider>
			</AuthProvider>,
		);
		await userEvent.type(await screen.findByPlaceholderText('you@company.com'), 'a@b.c');
		await userEvent.type(screen.getByPlaceholderText('Enter your password'), 'secret');
		await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
		await userEvent.click(await screen.findByRole('button', { name: 'submit-code' }));
		expect(await screen.findByText('challenge_expired: This sign-in step has expired.')).toBeTruthy();
	});

	it('shows a fallback when no component is registered for the challenge type', async () => {
		vi.stubGlobal('fetch', makeFetch({ login: () => resp(challengeResp) }));

		render(
			<AuthProvider apiBaseUrl="/api">
				<AuthChallengeRegistryProvider customAuthChallenges={{}}>
					<LoginPage apiBaseUrl="/api" />
				</AuthChallengeRegistryProvider>
			</AuthProvider>,
		);

		const email = await screen.findByPlaceholderText('you@company.com');
		await userEvent.type(email, 'a@b.c');
		await userEvent.type(screen.getByPlaceholderText('Enter your password'), 'secret');
		await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));

		expect(await screen.findByText(/cannot show the sign-in step/)).toBeTruthy();
	});
});

describe('a session that ends', () => {
	function Form({ dirty }: { dirty: boolean }) {
		useUnsavedChanges(dirty, 0);
		return <input aria-label="note" defaultValue="" />;
	}
	const show = async (dirty: boolean, next = authResp) => {
		const me = vi.fn(() => resp({ user: authResp.user, csrfToken: 'session-token' }));
		vi.stubGlobal('fetch', makeFetch({ me, login: () => resp(next), other: () => resp({}, false, 401) }));
		render(
			<AuthProvider apiBaseUrl="/api">
				<ProtectedRoute apiBaseUrl="/api">
					<Form dirty={dirty} />
				</ProtectedRoute>
			</AuthProvider>,
		);
		await userEvent.type(await screen.findByLabelText('note'), 'typed');
		await act(async () => void (await authenticatedFetch('/api/orders', {}, '/api')));
		await screen.findByPlaceholderText('you@company.com');
	};
	const signIn = async () => {
		await userEvent.type(screen.getByPlaceholderText('you@company.com'), 'a@b.c');
		await userEvent.type(screen.getByPlaceholderText('Enter your password'), 'secret');
		await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
	};

	it('keeps unsaved input below the sign-in page', async () => {
		await show(true);
		expect(screen.getByRole('alert')).toHaveTextContent('Your session has ended');
		expect(screen.getByLabelText('note')).not.toBeVisible();
		await signIn();
		await waitFor(() => expect(screen.getByLabelText('note')).toBeVisible());
		expect(screen.getByLabelText('note')).toHaveValue('typed');
	});

	it('gives another user nothing of it', async () => {
		await show(true, { ...authResp, user: { id: '2', email: 'bob@example.com' } });
		await signIn();
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
		expect(screen.getByLabelText('note')).toHaveValue('');
	});

	it('without unsaved input leaves nothing of the panel in the page', async () => {
		await show(false);
		expect(screen.queryByLabelText('note')).toBeNull();
	});
});

describe('resolveRegistries authChallenges', () => {
	it('merges plugin authChallenges and lets app entries win', () => {
		const PluginUI = () => null;
		const AppUI = () => null;
		const plugin = definePluginClient({ name: '2fa', authChallenges: { '2fa-totp': PluginUI } });

		const registries = resolveRegistries({
			plugins: [plugin],
			authChallenges: { 'email-code': AppUI },
		});

		expect(registries.authChallenges['2fa-totp']).toBe(PluginUI);
		expect(registries.authChallenges['email-code']).toBe(AppUI);
	});
});

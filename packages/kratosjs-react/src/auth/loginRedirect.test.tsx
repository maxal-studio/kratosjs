import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { safeRedirectPath } from './loginRedirect';
import { AuthProvider } from './AuthContext';
import { ProtectedRoute } from './ProtectedRoute';

const nav = vi.hoisted(() => ({ navigateTo: vi.fn() }));
vi.mock('../utils/browserNavigation', () => nav);

describe('safeRedirectPath', () => {
	it.each([
		['?redirect=%2Fviews%2Fdashboard', '/views/dashboard'],
		['?redirect=%2Fadmin%2Fposts%3Fpage%3D2%23top', '/admin/posts?page=2#top'],
		['?redirect=/', '/'],
	])('accepts the same-origin path in %s', (search, expected) => {
		expect(safeRedirectPath(search)).toBe(expected);
	});

	it.each([
		'',
		'?redirect=',
		'?redirect=%2F%2Fevil.com',
		'?redirect=%2F%5Cevil.com',
		'?redirect=https%3A%2F%2Fevil.com',
		'?redirect=javascript%3Aalert(1)',
		'?redirect=views%2Fdashboard',
		'?redirect=%2F%09%2Fevil.com',
		'?redirect=%2Fa%5Cb',
		'?redirect=%2F.%2F%2Fevil.com',
		'?redirect=%2Fx%2F..%2F%2Fevil.com',
		'?redirect=%2F%252e%252e%2F%2Fevil.com',
	])('rejects %s', search => {
		expect(safeRedirectPath(search)).toBeNull();
	});
});

function resp(data: any, ok = true, status = 200) {
	return { ok, status, json: async () => data, headers: new Headers() } as unknown as Response;
}

function stubAuthFetch() {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string | URL) => {
			const u = String(url);
			if (u.includes('/auth/csrf')) return resp({ csrfToken: 'pre-session' });
			if (u.includes('/auth/login'))
				return resp({ status: 'authenticated', user: { id: '1', email: 'a@b.c' }, csrfToken: 'session' });
			if (u.includes('/auth/me')) return resp({ code: 'missing_credentials' }, false, 401);
			if (u.includes('/auth/providers'))
				return resp({ providers: [{ name: 'password', label: 'Email', type: 'credentials' }] });
			return resp({}, false, 404);
		}),
	);
}

async function signIn() {
	render(
		<AuthProvider apiBaseUrl="/api">
			<ProtectedRoute apiBaseUrl="/api">
				<div>panel</div>
			</ProtectedRoute>
		</AuthProvider>,
	);
	fireEvent.change(await screen.findByLabelText(/email/i), { target: { value: 'a@b.c' } });
	fireEvent.change(screen.getByLabelText(/password/i), { target: { value: 'x' } });
	fireEvent.submit(screen.getByLabelText(/password/i).closest('form')!);
}

describe('login ?redirect=', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		nav.navigateTo.mockReset();
		window.history.replaceState(null, '', '/');
	});

	it('goes to the redirect path after sign-in', async () => {
		stubAuthFetch();
		window.history.replaceState(null, '', '/admin/login?redirect=%2Fviews%2Fdashboard');
		await signIn();
		await waitFor(() => expect(nav.navigateTo).toHaveBeenCalledWith('/views/dashboard'));
	});

	it('ignores an off-site redirect and stays in the panel', async () => {
		stubAuthFetch();
		window.history.replaceState(null, '', '/admin/login?redirect=%2F%2Fevil.com');
		await signIn();
		await screen.findByText('panel');
		expect(nav.navigateTo).not.toHaveBeenCalled();
	});
});

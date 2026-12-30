import { afterEach, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AdminPanel } from './AdminPanel';

vi.mock('../auth/AuthContext', async original => ({
	...(await original<object>()),
	useAuth: () => ({ user: { id: 1 } }),
}));

afterEach(() => {
	document.getElementById('kratos-settings')?.remove();
	vi.unstubAllGlobals();
});

it.each([
	['{"title":"Corner Shop"}', 'Loading Corner Shop...'],
	['{}', 'Loading...'],
])('the first screen names the panel, not the framework (%s)', (settings, text) => {
	vi.stubGlobal('fetch', () => new Promise(() => {}));
	vi.stubGlobal('matchMedia', () => ({ matches: false }));
	document.head.insertAdjacentHTML(
		'beforeend',
		`<script type="application/json" id="kratos-settings">${settings}</script>`,
	);
	render(<AdminPanel apiBaseUrl="/api" />);
	expect(screen.getByText(text)).toBeInTheDocument();
});

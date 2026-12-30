import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from './AuthContext';
import { Loader2 } from 'lucide-react';
import { LoginPage } from './LoginPage';
import { useEscape } from '../hooks/useEscape';
import { reachableIn, useFocusTrap } from '../hooks/useFocusTrap';
import { translate } from '../i18n/activeLocale';
import { followLoginRedirect } from './loginRedirect';

interface ProtectedRouteProps {
	children: React.ReactNode;
	apiBaseUrl: string;
	fallback?: React.ReactNode;
}

/**
 * ProtectedRoute - Wraps content that requires authentication
 * Shows LoginPage if not authenticated, otherwise shows children
 */
export function ProtectedRoute({ children, apiBaseUrl, fallback }: ProtectedRouteProps) {
	const { user, loading, sessionExpired } = useAuth();
	// The server's viewAuth sends browsers to `<panel>/login?redirect=<path>`: once
	// signed in (password, challenge or a restored session), go back to that path.
	const [leaving, setLeaving] = useState(false);
	useEffect(() => {
		if (user && followLoginRedirect()) setLeaving(true);
	}, [user]);

	if (loading || leaving) {
		return (
			<div className="min-h-screen bg-base flex items-center justify-center">
				<div className="text-center">
					<Loader2 className="w-12 h-12 text-accent-text animate-spin mx-auto" />
					<p className="mt-4 text-fg-secondary">{translate('core:common.loading_ellipsis')}</p>
				</div>
			</div>
		);
	}

	if (!user) {
		if (fallback) {
			return <>{fallback}</>;
		}
		return <LoginPage apiBaseUrl={apiBaseUrl} />;
	}

	return (
		// (another user who signs in after the session ended gets a fresh panel)
		<React.Fragment key={user.id}>
			{/* `contents`: the wrapper is there to hide the panel without unmounting it */}
			<div style={{ display: sessionExpired ? 'none' : 'contents' }}>{children}</div>
			{sessionExpired && <SignInAgain>{fallback ?? <LoginPage apiBaseUrl={apiBaseUrl} />}</SignInAgain>}
		</React.Fragment>
	);
}

/** Covers everything, drawers and dialogs too, until the user has signed in. */
function SignInAgain({ children }: { children: React.ReactNode }) {
	const layer = useRef<HTMLDivElement>(null);
	useFocusTrap(layer, true, () => reachableIn(layer.current)[0]);
	// Escape must not close what is below
	useEscape(true, () => {});
	return createPortal(
		<div ref={layer} tabIndex={-1} className="fixed inset-0 z-[200] overflow-y-auto bg-base focus:outline-none">
			<p role="alert" className="bg-warning-soft px-4 py-2 text-center text-sm font-medium text-warning-text">
				{translate('core:error.session_expired')}
			</p>
			{children}
		</div>,
		document.body,
	);
}

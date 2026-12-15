import React, { useState, useEffect, useCallback, useRef } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useResourceModal } from '../contexts/ResourceModalContext';
import { PanelMetadataProvider } from '../contexts/PanelMetadataContext';
import { PanelProviders } from '../contexts/PanelProviders';
import { Header } from './layout/Header';
import { Sidebar } from './layout/Sidebar';
import { ResourceListPage } from '../pages/ResourceListPage';
import { PageRenderer } from './pages/PageRenderer';
import { ResourceModalRenderer } from './ResourceModalRenderer';
import { ErrorBoundary } from './errors/ErrorBoundary';
import { Slot } from '../slots/Slot';
import { PillButton } from './ui/PillButton';
import { AdminPanelProps } from '../types';
import { usePanelMetadata } from '../hooks/usePanelMetadata';
import { useTranslation } from '../i18n/useTranslation';
import { useLocale } from '../i18n/useLocale';
import { useModalUrlSync } from '../hooks/useModalUrlSync';
import { getRouterBasename, withPanelBase, stripPanelBase } from '../utils/panelPath';

export type { PageMetadata } from './layout/Sidebar';

function AdminPanelContent({ apiBaseUrl, panelId }: { apiBaseUrl: string; panelId?: string }) {
	const { t } = useTranslation();
	const { locale } = useLocale();
	const [darkMode, setDarkMode] = useState(() => {
		const stored = localStorage.getItem('darkMode');
		if (stored !== null) {
			return stored === 'true';
		}
		return window.matchMedia('(prefers-color-scheme: dark)').matches;
	});

	const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

	// Navigation renders as soon as /meta arrives; badges fill in independently.
	const { metadata: panelMetadata, loading, error } = usePanelMetadata(apiBaseUrl, panelId, locale);

	// Apply dark mode to document
	useEffect(() => {
		if (darkMode) {
			document.documentElement.classList.add('dark');
			localStorage.setItem('darkMode', 'true');
		} else {
			document.documentElement.classList.remove('dark');
			localStorage.setItem('darkMode', 'false');
		}
	}, [darkMode]);

	if (loading) {
		return (
			<div className="min-h-screen bg-base flex items-center justify-center">
				<div className="text-center">
					<Loader2 className="w-12 h-12 text-accent animate-spin mx-auto" />
					<p className="mt-4 text-fg-secondary">{t('core:panel.loading')}</p>
				</div>
			</div>
		);
	}

	if (error) {
		return (
			<div className="min-h-screen bg-base flex items-center justify-center">
				<div className="text-center p-8 bg-surface border border-border rounded-xl max-w-md">
					<AlertTriangle className="w-16 h-16 text-red-500 mx-auto mb-4" />
					<h2 className="text-xl font-semibold text-fg mb-2">{t('core:panel.connection_error')}</h2>
					<p className="text-fg-secondary mb-4">{error}</p>
					<PillButton variant="primary" onClick={() => window.location.reload()}>
						{t('core:common.retry')}
					</PillButton>
				</div>
			</div>
		);
	}

	if (!panelMetadata) {
		return (
			<div className="min-h-screen bg-base flex items-center justify-center">
				<div className="text-center p-8 bg-surface border border-border rounded-lg max-w-md">
					<p className="text-fg-secondary">{t('core:panel.empty')}</p>
				</div>
			</div>
		);
	}

	// Determine default route: first page if available, otherwise first resource
	const defaultRoute =
		panelMetadata.pages.length > 0
			? `/page/${panelMetadata.pages[0].slug}`
			: panelMetadata.resources.length > 0
				? `/${panelMetadata.resources[0].slug}`
				: '/';

	return (
		<PanelMetadataProvider resources={panelMetadata.resources} pages={panelMetadata.pages}>
			<div className="flex min-h-screen bg-base transition-colors">
				<Sidebar
					panelTitle={panelMetadata.title}
					panelIcon={panelMetadata.icon}
					panelFavicon={panelMetadata.favicon}
					resources={panelMetadata.resources}
					pages={panelMetadata.pages}
					mobileOpen={mobileSidebarOpen}
					onMobileClose={() => setMobileSidebarOpen(false)}
				/>

				<div className="flex min-w-0 flex-1 flex-col">
					<Header
						panelId={panelMetadata.id}
						darkMode={darkMode}
						onDarkModeToggle={() => setDarkMode(!darkMode)}
						onMobileMenuToggle={() => setMobileSidebarOpen(!mobileSidebarOpen)}
						apiBaseUrl={apiBaseUrl}
						globalSearchAvailable={panelMetadata.globalSearchAvailable}
					/>

					<main className="flex-1 overflow-hidden">
						<div className="h-full w-full overflow-auto p-4 sm:p-6">
							<ErrorBoundary label="this page">
								<Routes>
									<Route path="/" element={<Navigate to={defaultRoute} replace />} />
									{panelMetadata.pages.map(page => (
										<Route
											key={page.slug}
											path={`/page/${page.slug}`}
											element={<PageRenderer pageSlug={page.slug} apiBaseUrl={apiBaseUrl} />}
										/>
									))}
									{panelMetadata.resources.map(resource => (
										<Route
											key={resource.slug}
											path={`/${resource.slug}/*`}
											element={
												<ResourceListPage
													apiBaseUrl={apiBaseUrl}
													resourceSlug={resource.slug}
													resourceName={resource.label}
													pluralLabel={resource.pluralLabel}
												/>
											}
										/>
									))}
									<Route path="*" element={<Navigate to={defaultRoute} replace />} />
								</Routes>
							</ErrorBoundary>
						</div>
					</main>

					<Slot
						name="panel.footer"
						as="footer"
						className="shrink-0 border-t border-border px-4 py-3 sm:px-6"
					/>
				</div>

				<ModalStackRenderer apiBaseUrl={apiBaseUrl} />
			</div>
		</PanelMetadataProvider>
	);
}

/**
 * Renders all modals in the modal stack
 */
function ModalStackRenderer({ apiBaseUrl }: { apiBaseUrl: string }) {
	const { modalStack, closeModal, closeAllModals } = useResourceModal();

	// Keep the address bar in sync with the top of the modal stack (single source of
	// truth). Handles every opener uniformly via replaceState — no redirect/remount.
	useModalUrlSync(modalStack);

	// Refs so handlers always read the latest values without being recreated.
	// ResourceModalRenderer is memoized and ignores onClose/onCloseAll prop updates.
	const modalStackRef = useRef(modalStack);
	modalStackRef.current = modalStack;

	// When back is pressed on modal M, replaceState to the now-visible state:
	//   - Parent exists → /${parent.resource}/${parent.recordId}
	//   - M was the last modal → /${M.resource}  (the list)
	// We use replaceState (not navigate) so React Router's internal location is never
	// mutated — no modal refresh/flash.  Re-opening still works because navigate() from
	// a row-click always produces a new location.key, which ResourceListPage watches.
	//
	// IMPORTANT: only update the URL if it currently belongs to one of the open modal
	// resources.  If the user opened a modal via a cross-resource deeplink the URL bar
	// still shows the origin page (e.g. /withdrawals) — we must not overwrite that.
	const handleCloseModal = useCallback(() => {
		const stack = modalStackRef.current;
		if (stack.length === 0) return;

		const closing = stack[stack.length - 1];
		closeModal();

		if (stack.length === 1) {
			// Last modal closing — restore to where the user came from.
			// originUrl is set when the modal was opened via a cross-resource deeplink
			// (pushState updated the address bar; originUrl holds the prior URL).
			// Without originUrl, only update if the address bar is on this resource.
			if (closing.originUrl) {
				window.history.replaceState(null, '', withPanelBase(closing.originUrl));
			} else {
				const firstSegment = stripPanelBase(window.location.pathname).split('/').filter(Boolean)[0] ?? '';
				if (firstSegment === closing.resource) {
					window.history.replaceState(null, '', withPanelBase(`/${closing.resource}`));
				}
			}
		} else {
			// Parent modal is still visible — show the parent's own URL.
			// NOTE: we use the parent's resource/id, NOT parent.originUrl.
			// originUrl means "where to go when *the parent itself* closes",
			// not the URL to display while the parent is still open.
			const parent = stack[stack.length - 2];
			window.history.replaceState(null, '', withPanelBase(`/${parent.resource}/${parent.recordId || ''}`));
		}
	}, [closeModal]);

	// Close All: jump straight to the origin (before any modal was opened).
	const handleCloseAll = useCallback(() => {
		const stack = modalStackRef.current;
		if (stack.length === 0) return;

		const root = stack[0];
		closeAllModals();

		if (root.originUrl) {
			// Root was opened via deeplink — restore the page the user came from.
			window.history.replaceState(null, '', withPanelBase(root.originUrl));
		} else {
			// URL-based root — only reset to the list if the address bar is on it.
			const firstSegment = stripPanelBase(window.location.pathname).split('/').filter(Boolean)[0] ?? '';
			if (firstSegment === root.resource) {
				window.history.replaceState(null, '', withPanelBase(`/${root.resource}`));
			}
		}
	}, [closeAllModals]);

	return (
		<>
			{modalStack.map(modal => (
				<ResourceModalRenderer
					key={`${modal.resource}-${modal.recordId || 'create'}-${modal.mode}-${modal.depth}`}
					modal={modal}
					apiBaseUrl={apiBaseUrl}
					onClose={handleCloseModal}
					onCloseAll={handleCloseAll}
				/>
			))}
		</>
	);
}

export function AdminPanel({
	apiBaseUrl,
	panelId,
	customFields,
	customColumns,
	customWidgets,
	customBlocks,
	customAuthChallenges,
	customSlots,
	i18nConfig,
}: AdminPanelProps) {
	return (
		<BrowserRouter basename={getRouterBasename()}>
			<PanelProviders
				apiBaseUrl={apiBaseUrl}
				customFields={customFields}
				customColumns={customColumns}
				customWidgets={customWidgets}
				customBlocks={customBlocks}
				customAuthChallenges={customAuthChallenges}
				customSlots={customSlots}
				i18nConfig={i18nConfig}>
				<AdminPanelContent apiBaseUrl={apiBaseUrl} panelId={panelId} />
			</PanelProviders>
		</BrowserRouter>
	);
}

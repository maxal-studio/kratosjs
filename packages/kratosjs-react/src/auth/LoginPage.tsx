import React, { useState, useEffect, useMemo } from 'react';
import { AuthProvider, PendingChallenge } from './types';
import { AuthApiClient } from './authApiClient';
import { useAuth } from './AuthContext';
import { useAuthChallengeRegistry } from '../contexts/AuthChallengeRegistryContext';
import { Icon } from '../components/utils/Icon';
import { cn } from '../utils/classNames';
import { Button, IconButton, Input, Label, ErrorAlert, Spinner } from '../components/ui';
import { PanelBrandMark } from '../components/layout/PanelBrandMark';
import { Moon, Sun, ArrowLeft } from 'lucide-react';
import { useTranslation } from '../i18n/useTranslation';
import { LocaleSwitcher } from '../i18n/LocaleSwitcher';
import { Slot } from '../slots/Slot';
import { translate } from '../i18n/activeLocale';

interface PanelBranding {
	title?: string;
	icon?: string;
	favicon?: string;
}

interface LoginPageProps {
	apiBaseUrl: string;
	onSuccess?: () => void;
}

function useDarkMode() {
	const [darkMode, setDarkMode] = useState(() => {
		const stored = localStorage.getItem('darkMode');
		if (stored !== null) {
			return stored === 'true';
		}
		return window.matchMedia('(prefers-color-scheme: dark)').matches;
	});

	useEffect(() => {
		document.documentElement.classList.toggle('dark', darkMode);
		localStorage.setItem('darkMode', String(darkMode));
	}, [darkMode]);

	return [darkMode, setDarkMode] as const;
}

/** Returns the i18n key for the login subtitle (translated at the call site). */
function getSubtitleKey(providers: AuthProvider[], selectedProvider: AuthProvider | null): string {
	if (providers.length > 1 && !selectedProvider) {
		return 'core:auth.choose_provider';
	}

	const provider = selectedProvider ?? providers[0];
	if (provider?.type === 'oauth') {
		return 'core:auth.continue';
	}

	return 'core:auth.enter_credentials';
}

interface ProviderButtonProps {
	provider: AuthProvider;
	onSelect: (provider: AuthProvider) => void;
}

function ProviderButton({ provider, onSelect }: ProviderButtonProps) {
	const hasCustomStyle = Boolean(provider.buttonStyle?.backgroundColor);

	return (
		<Button
			type="button"
			variant={hasCustomStyle ? 'primary' : 'secondary'}
			className={cn('w-full h-11', hasCustomStyle && 'border-transparent')}
			style={
				hasCustomStyle
					? {
							backgroundColor: provider.buttonStyle!.backgroundColor,
							color: provider.buttonStyle!.textColor || '#ffffff',
							borderColor: provider.buttonStyle!.borderColor || provider.buttonStyle!.backgroundColor,
						}
					: undefined
			}
			icon={
				provider.icon ? (
					<Icon name={provider.icon as any} className={cn('h-4 w-4', !hasCustomStyle && 'text-fg')} />
				) : undefined
			}
			onClick={() => onSelect(provider)}>
			{provider.label}
		</Button>
	);
}

/**
 * Renders the active login challenge (e.g. 2FA) using the plugin-registered component for
 * its `type`. Owns the per-attempt submitting/error state and wires the challenge UI to
 * `verifyChallenge` / `cancelChallenge` from the auth context.
 */
function ChallengeStep({ challenge }: { challenge: PendingChallenge }) {
	const { t } = useTranslation();
	const { verifyChallenge, cancelChallenge } = useAuth();
	const registry = useAuthChallengeRegistry();
	const ChallengeComponent = registry[challenge.type];
	const [error, setError] = useState<string | null>(null);
	const [errorCode, setErrorCode] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);

	if (!ChallengeComponent) {
		return (
			<div className="space-y-4">
				<ErrorAlert message={t('core:error.challenge_unsupported', { type: challenge.type })} />
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="-ml-2 h-8 px-2 text-fg-secondary"
					icon={<ArrowLeft className="h-4 w-4" />}
					onClick={cancelChallenge}>
					{t('core:auth.back_to_signin')}
				</Button>
			</div>
		);
	}

	const handleSubmit = async (payload: unknown) => {
		setSubmitting(true);
		setError(null);
		setErrorCode(null);
		try {
			await verifyChallenge(payload);
		} catch (err: any) {
			setError(err.message || t('core:auth.verification_failed'));
			setErrorCode(typeof err?.code === 'string' ? err.code : null);
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<ChallengeComponent
			data={challenge.data}
			onSubmit={handleSubmit}
			onCancel={cancelChallenge}
			error={error}
			errorCode={errorCode}
			submitting={submitting}
		/>
	);
}

/** The OAuth error codes the callback puts in `?kratos_auth_error=`, as translation keys. */
const OAUTH_ERRORS: Record<string, string> = {
	access_denied: 'core:auth.oauth_access_denied',
	identity_not_linked: 'core:auth.oauth_identity_not_linked',
	email_not_verified: 'core:auth.oauth_email_not_verified',
	link_refused: 'core:auth.oauth_link_refused',
	identity_in_use: 'core:auth.oauth_identity_in_use',
	invalid_state: 'core:auth.oauth_expired',
	link_session_mismatch: 'core:auth.oauth_expired',
};

/** Read and drop `?kratos_auth_error=` from the address: the OAuth callback's failure. */
function takeOAuthError(): string | null {
	if (typeof window === 'undefined') return null;
	const url = new URL(window.location.href);
	const code = url.searchParams.get('kratos_auth_error');
	if (!code) return null;
	url.searchParams.delete('kratos_auth_error');
	window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
	return code;
}

/** A password reset link (`?reset_token=…&email=…`), if the page was opened from one. */
function resetLinkOf(): { token: string; email: string } | null {
	if (typeof window === 'undefined') return null;
	const params = new URLSearchParams(window.location.search);
	const token = params.get('reset_token');
	const email = params.get('email');
	return token && email ? { token, email } : null;
}

const FIELD_INPUT: Record<string, { type: string; autoComplete: string; labelKey: string; placeholderKey?: string }> = {
	email: {
		type: 'email',
		autoComplete: 'email',
		labelKey: 'core:auth.email',
		placeholderKey: 'core:auth.email_placeholder',
	},
	password: {
		type: 'password',
		autoComplete: 'current-password',
		labelKey: 'core:auth.password',
		placeholderKey: 'core:auth.password_placeholder',
	},
	code: { type: 'text', autoComplete: 'one-time-code', labelKey: 'core:auth.code' },
};

/**
 * LoginPage - Displays authentication providers and handles login: credentials forms (the
 * method's `fields`), email codes, OAuth buttons and "forgot your password".
 */
export function LoginPage({ apiBaseUrl, onSuccess }: LoginPageProps) {
	const { t } = useTranslation();
	const { login, pendingChallenge } = useAuth();
	const [allProviders, setProviders] = useState<AuthProvider[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [selectedProvider, setSelectedProvider] = useState<AuthProvider | null>(null);
	const [values, setValues] = useState<Record<string, string>>({});
	const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
	const [view, setView] = useState<'signin' | 'forgot' | 'reset'>(() => (resetLinkOf() ? 'reset' : 'signin'));
	const [submitting, setSubmitting] = useState(false);
	const [panelBranding, setPanelBranding] = useState<PanelBranding>({});
	const [darkMode, setDarkMode] = useDarkMode();

	const apiClient = useMemo(() => new AuthApiClient(apiBaseUrl), [apiBaseUrl]);

	// "Forgot your password?" is a link under the form, not a sign-in button
	const providers = useMemo(() => allProviders.filter(p => p.type !== 'password_reset'), [allProviders]);
	const resetProvider = allProviders.find(p => p.type === 'password_reset') ?? null;

	const showProviderPicker = providers.length > 1 && !selectedProvider;
	const activeProvider = selectedProvider ?? (providers.length === 1 ? providers[0] : null);
	const showCredentialsForm = activeProvider?.type === 'credentials';
	const showEmailCodeForm = activeProvider?.type === 'email_code';
	const showOAuthPrompt = activeProvider?.type === 'oauth' && !showProviderPicker;
	const showBackLink =
		providers.length > 1 && (selectedProvider?.type === 'credentials' || selectedProvider?.type === 'email_code');
	const fields = activeProvider?.fields?.length ? activeProvider.fields : ['email', 'password'];
	const setValue = (name: string, value: string) => setValues(current => ({ ...current, [name]: value }));

	// Back from an OAuth provider with an error: say what happened
	useEffect(() => {
		const code = takeOAuthError();
		if (code) setError(t(OAUTH_ERRORS[code] ?? 'core:auth.oauth_failed'));
	}, []);

	const subtitle = useMemo(() => t(getSubtitleKey(providers, selectedProvider)), [providers, selectedProvider, t]);

	// Load panel branding for the login screen (meta endpoint allows unauthenticated access)
	useEffect(() => {
		const fetchBranding = async () => {
			try {
				const response = await fetch(`${apiBaseUrl}/meta`);
				if (!response.ok) return;
				const meta = await response.json();
				setPanelBranding({
					title: meta.title,
					icon: meta.icon,
					favicon: meta.favicon,
				});
			} catch {
				// Branding is optional — fall back to defaults
			}
		};

		fetchBranding();
	}, [apiBaseUrl]);

	// Fetch available providers
	useEffect(() => {
		const fetchProviders = async () => {
			try {
				const providerList = await apiClient.getProviders();
				setProviders(providerList);
				if (providerList.length === 1) {
					setSelectedProvider(providerList[0]);
				}
			} catch (err: any) {
				setError(err.message || t('core:auth.providers_load_failed'));
			} finally {
				setLoading(false);
			}
		};

		fetchProviders();
	}, [apiClient]);

	const handleProviderSelect = async (provider: AuthProvider) => {
		if (provider.type === 'oauth') {
			// The server keeps PKCE, state and nonce in a flow row and answers the provider's
			// URL; it brings the browser back to this path (the query keeps `?redirect=`)
			setError(null);
			try {
				const url = await apiClient.startOAuth(
					provider.name,
					window.location.pathname + window.location.search,
				);
				window.location.assign(url);
			} catch (err: any) {
				setError(err?.message || t('core:auth.oauth_failed'));
			}
			return;
		}

		setSelectedProvider(provider);
		setError(null);
		setNotice(null);
		setCodeSentTo(null);
	};

	/** Run a request with the form's submitting/error state. */
	const run = async (task: () => Promise<void>, fallbackKey: string) => {
		setSubmitting(true);
		setError(null);
		try {
			await task();
		} catch (err: any) {
			setError(err?.message || t(fallbackKey));
		} finally {
			setSubmitting(false);
		}
	};

	const handleSubmit = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!activeProvider) return;
		await run(async () => {
			const credentials = Object.fromEntries(fields.map(field => [field, values[field] ?? '']));
			await login(activeProvider.name, credentials);
			onSuccess?.();
		}, 'core:auth.login_failed');
	};

	const handleEmailCode = async (e: React.FormEvent) => {
		e.preventDefault();
		if (!activeProvider) return;
		const email = (values.email ?? '').trim();
		if (!codeSentTo) {
			await run(async () => {
				await apiClient.requestEmailCode(email);
				setCodeSentTo(email);
				setNotice(t('core:auth.code_sent', { email }));
			}, 'core:auth.code_send_failed');
			return;
		}
		await run(async () => {
			await login(activeProvider.name, { email: codeSentTo, code: (values.code ?? '').trim() });
			onSuccess?.();
		}, 'core:auth.login_failed');
	};

	const handleForgot = async (e: React.FormEvent) => {
		e.preventDefault();
		await run(async () => {
			await apiClient.requestPasswordReset((values.email ?? '').trim());
			setNotice(t('core:auth.reset_sent'));
		}, 'core:auth.reset_failed');
	};

	const handleReset = async (e: React.FormEvent) => {
		e.preventDefault();
		const link = resetLinkOf();
		if (!link) return;
		await run(async () => {
			await apiClient.confirmPasswordReset({ ...link, password: values.newPassword ?? '' });
			// The link is used: drop it from the address, then sign in with the new password
			const url = new URL(window.location.href);
			url.searchParams.delete('reset_token');
			url.searchParams.delete('email');
			window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
			setValues({ email: link.email });
			setView('signin');
			setNotice(t('core:auth.reset_done'));
		}, 'core:auth.reset_failed');
	};

	const backToSignIn = () => {
		setView('signin');
		setError(null);
		setNotice(null);
	};

	if (loading) {
		return (
			<div className="flex min-h-screen items-center justify-center bg-base px-6">
				<div className="text-center">
					<Spinner size="lg" className="mx-auto text-accent-text" />
					<p className="mt-4 text-sm text-fg-secondary">{translate('core:auth.preparing')}</p>
				</div>
			</div>
		);
	}

	return (
		<div className="relative flex min-h-screen items-center justify-center bg-base px-6 py-12">
			<div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
				<div className="absolute -top-32 left-1/2 h-80 w-80 -translate-x-1/2 rounded-full bg-accent-soft/50 blur-3xl" />
				<div className="absolute bottom-0 right-0 h-72 w-72 translate-x-1/4 translate-y-1/4 rounded-full bg-accent-soft/25 blur-3xl" />
			</div>

			<IconButton
				variant="secondary"
				size="sm"
				aria-label={darkMode ? t('core:panel.toggle_light') : t('core:panel.toggle_dark')}
				title={darkMode ? t('core:panel.toggle_light') : t('core:panel.toggle_dark')}
				onClick={() => setDarkMode(!darkMode)}
				className="absolute right-4 top-4 z-10 sm:right-6 sm:top-6">
				{darkMode ? <Sun className="h-4 w-4 text-warning-text" /> : <Moon className="h-4 w-4" />}
			</IconButton>

			<div className="relative w-full max-w-[420px]">
				<header className="mb-8 text-center">
					<div className="mx-auto mb-5 flex justify-center">
						<PanelBrandMark icon={panelBranding.icon} favicon={panelBranding.favicon} size="lg" />
					</div>
					<h1 className="text-2xl font-semibold tracking-tight text-fg">
						{pendingChallenge
							? t('core:auth.verify_identity')
							: panelBranding.title
								? t('core:auth.sign_in_to', { title: panelBranding.title })
								: t('core:auth.welcome_back')}
					</h1>
					<p className="mt-2 text-sm text-fg-secondary">
						{pendingChallenge ? t('core:auth.complete_step') : subtitle}
					</p>
				</header>

				<Slot name="login.top" as="div" className="mb-6 space-y-4 empty:hidden" />

				<div className="rounded-xl border border-border bg-surface p-6 shadow-soft sm:p-8">
					{pendingChallenge && <ChallengeStep challenge={pendingChallenge} />}

					{!pendingChallenge && error && (
						<ErrorAlert message={error} onDismiss={() => setError(null)} className="mb-6" />
					)}

					{!pendingChallenge && view === 'signin' && showProviderPicker && (
						<div className="space-y-3">
							{providers.map(provider => (
								<ProviderButton
									key={provider.name}
									provider={provider}
									onSelect={handleProviderSelect}
								/>
							))}
						</div>
					)}

					{!pendingChallenge && view === 'signin' && showOAuthPrompt && activeProvider && (
						<div className="space-y-4">
							<ProviderButton provider={activeProvider} onSelect={handleProviderSelect} />
							<p className="text-center text-xs text-fg-muted">
								{t('core:auth.redirect_notice', { provider: activeProvider.label })}
							</p>
						</div>
					)}

					{!pendingChallenge && notice && (
						<p role="status" className="mb-6 rounded-md bg-accent-soft px-3 py-2 text-sm text-fg">
							{notice}
						</p>
					)}

					{!pendingChallenge && view === 'forgot' && (
						<form onSubmit={handleForgot} className="space-y-5">
							<div className="space-y-2">
								<Label htmlFor="reset-email" required>
									{t('core:auth.email')}
								</Label>
								<Input
									id="reset-email"
									type="email"
									required
									autoFocus
									autoComplete="email"
									value={values.email ?? ''}
									onChange={e => setValue('email', e.target.value)}
									placeholder={t('core:auth.email_placeholder')}
								/>
							</div>
							<Button type="submit" loading={submitting} className="w-full h-11">
								{t('core:auth.send_reset_link')}
							</Button>
							<Button type="button" variant="ghost" size="sm" className="w-full" onClick={backToSignIn}>
								{t('core:auth.back_to_signin')}
							</Button>
						</form>
					)}

					{!pendingChallenge && view === 'reset' && (
						<form onSubmit={handleReset} className="space-y-5">
							<div className="space-y-2">
								<Label htmlFor="new-password" required>
									{t('core:auth.new_password')}
								</Label>
								<Input
									id="new-password"
									type="password"
									required
									minLength={8}
									autoFocus
									autoComplete="new-password"
									value={values.newPassword ?? ''}
									onChange={e => setValue('newPassword', e.target.value)}
								/>
							</div>
							<Button type="submit" loading={submitting} className="w-full h-11">
								{t('core:auth.set_new_password')}
							</Button>
							<Button type="button" variant="ghost" size="sm" className="w-full" onClick={backToSignIn}>
								{t('core:auth.back_to_signin')}
							</Button>
						</form>
					)}

					{!pendingChallenge && view === 'signin' && showEmailCodeForm && (
						<form onSubmit={handleEmailCode} className="space-y-5">
							{showBackLink && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="-ml-2 h-8 px-2 text-fg-secondary"
									icon={<ArrowLeft className="h-4 w-4" />}
									onClick={() => {
										setSelectedProvider(null);
										setError(null);
										setNotice(null);
										setCodeSentTo(null);
									}}>
									{t('core:auth.back_to_options')}
								</Button>
							)}
							{!codeSentTo ? (
								<div className="space-y-2">
									<Label htmlFor="email" required>
										{t('core:auth.email')}
									</Label>
									<Input
										id="email"
										type="email"
										required
										autoFocus
										autoComplete="email"
										value={values.email ?? ''}
										onChange={e => setValue('email', e.target.value)}
										placeholder={t('core:auth.email_placeholder')}
									/>
								</div>
							) : (
								<div className="space-y-2">
									<Label htmlFor="code" required>
										{t('core:auth.code')}
									</Label>
									<Input
										id="code"
										type="text"
										inputMode="numeric"
										required
										autoFocus
										autoComplete="one-time-code"
										value={values.code ?? ''}
										onChange={e => setValue('code', e.target.value)}
									/>
								</div>
							)}
							<Button type="submit" loading={submitting} className="w-full h-11">
								{codeSentTo ? t('core:auth.sign_in') : t('core:auth.send_code')}
							</Button>
							{codeSentTo && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="w-full"
									onClick={() => {
										setCodeSentTo(null);
										setNotice(null);
										setValue('code', '');
									}}>
									{t('core:auth.use_another_email')}
								</Button>
							)}
						</form>
					)}

					{!pendingChallenge && view === 'signin' && showCredentialsForm && (
						<form onSubmit={handleSubmit} className="space-y-5">
							{showBackLink && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="-ml-2 h-8 px-2 text-fg-secondary"
									icon={<ArrowLeft className="h-4 w-4" />}
									onClick={() => {
										setSelectedProvider(null);
										setError(null);
										setValues({});
									}}>
									{t('core:auth.back_to_options')}
								</Button>
							)}

							{/* The method's fields (a custom method's `button.fields`), email and password by default */}
							{fields.map((field, index) => {
								const input = FIELD_INPUT[field] ?? { type: 'text', autoComplete: 'off', labelKey: '' };
								return (
									<div key={field} className="space-y-2">
										<Label htmlFor={field} required>
											{input.labelKey ? t(input.labelKey) : field}
										</Label>
										<Input
											id={field}
											type={input.type}
											required
											value={values[field] ?? ''}
											onChange={e => setValue(field, e.target.value)}
											placeholder={input.placeholderKey ? t(input.placeholderKey) : undefined}
											autoComplete={input.autoComplete}
											autoFocus={index === 0}
										/>
									</div>
								);
							})}

							<Button type="submit" loading={submitting} className="w-full h-11">
								{t('core:auth.sign_in')}
							</Button>

							{resetProvider && fields.includes('password') && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="w-full text-fg-secondary"
									onClick={() => {
										setView('forgot');
										setError(null);
										setNotice(null);
									}}>
									{t('core:auth.forgot_password')}
								</Button>
							)}
						</form>
					)}

					{!pendingChallenge &&
						view === 'signin' &&
						!showProviderPicker &&
						!showOAuthPrompt &&
						!showCredentialsForm &&
						!showEmailCodeForm && (
							<p className="text-center text-sm text-fg-secondary">{t('core:auth.no_providers')}</p>
						)}
				</div>

				<Slot name="login.belowForm" as="div" className="mt-6 space-y-4 empty:hidden" />

				<div className="mt-6 flex justify-center">
					<LocaleSwitcher />
				</div>
			</div>
		</div>
	);
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { AuthApiClient } from './authApiClient';
import type { ConfirmMethodInfo, FreshAuthRequest } from './types';
import { setFreshAuthHandler } from '../api/authenticatedFetch';
import { sameApiBaseUrl } from '../api/csrf';
import { useAuthChallengeRegistry } from '../contexts/AuthChallengeRegistryContext';
import { Button, Input, Label, ErrorAlert } from '../components/ui';
import { useEscape } from '../hooks/useEscape';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useTranslation } from '../i18n/useTranslation';

interface Pending extends FreshAuthRequest {
	resolve: (confirmed: boolean) => void;
}

/**
 * Step-up for the admin (Gamnoid #8): when the panel API answers 403 `fresh_auth_required`
 * (an action or route with `requireFreshAuth`), this asks the user to confirm who they are
 * (`POST /auth/confirm`) and `authenticatedFetch` retries the request once. Methods: the
 * password, a mailed code (`emailCode`), or a registered challenge component for the method's
 * `challengeType` (the 2FA plugin's TOTP: the same component as at sign-in, `AuthChallengeProps`).
 */
export function FreshAuthProvider({ apiBaseUrl, children }: { apiBaseUrl: string; children: React.ReactNode }) {
	const [pending, setPending] = useState<Pending | null>(null);
	const inFlight = useRef<Promise<boolean> | null>(null);

	useEffect(() => {
		let previous: ReturnType<typeof setFreshAuthHandler> = null;
		const handler = (request: FreshAuthRequest): Promise<boolean> => {
			if (!sameApiBaseUrl(request.apiBaseUrl, apiBaseUrl)) {
				return previous ? previous(request) : Promise.resolve(false);
			}
			// Requests refused at once share one dialog
			inFlight.current ??= new Promise<boolean>(resolve => setPending({ ...request, resolve })).finally(() => {
				inFlight.current = null;
			});
			return inFlight.current;
		};
		previous = setFreshAuthHandler(handler);
		return () => {
			setFreshAuthHandler(previous);
		};
	}, [apiBaseUrl]);

	const settle = useCallback(
		(confirmed: boolean) => {
			pending?.resolve(confirmed);
			setPending(null);
		},
		[pending],
	);

	return (
		<>
			{children}
			{pending && <FreshAuthDialog apiBaseUrl={apiBaseUrl} methods={pending.methods} onDone={settle} />}
		</>
	);
}

/** A method's tab label: the known ones are translated, others show their name. */
function methodLabel(method: ConfirmMethodInfo, t: (key: string) => string): string {
	if (method.label) return method.label;
	if (method.name === 'password') return t('core:auth.password');
	if (method.name === 'emailCode') return t('core:auth.email_code');
	if (method.name === 'totp') return t('core:auth.authenticator_app');
	return method.name;
}

interface FreshAuthDialogProps {
	apiBaseUrl: string;
	methods: ConfirmMethodInfo[];
	/** true: confirmed; false: the user gave up. */
	onDone: (confirmed: boolean) => void;
}

/** The confirm dialog itself (also usable alone, e.g. before opening a settings page). */
export function FreshAuthDialog({ apiBaseUrl, methods, onDone }: FreshAuthDialogProps) {
	const { t } = useTranslation();
	const apiClient = useMemo(() => new AuthApiClient(apiBaseUrl), [apiBaseUrl]);
	const registry = useAuthChallengeRegistry();
	const [selected, setSelected] = useState<ConfirmMethodInfo>(methods[0]);
	const [error, setError] = useState<string | null>(null);
	const [errorCode, setErrorCode] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [secret, setSecret] = useState('');
	const [codeSent, setCodeSent] = useState(false);

	const panel = useRef<HTMLDivElement>(null);
	useEscape(true, () => onDone(false));
	useFocusTrap(panel, true);

	const choose = (method: ConfirmMethodInfo) => {
		setSelected(method);
		setError(null);
		setErrorCode(null);
		setSecret('');
		setCodeSent(false);
	};

	const submit = async (payload: unknown) => {
		setSubmitting(true);
		setError(null);
		setErrorCode(null);
		try {
			await apiClient.confirm(selected.name, payload);
			onDone(true);
		} catch (err: any) {
			setError(err?.message || t('core:auth.verification_failed'));
			setErrorCode(typeof err?.code === 'string' ? err.code : null);
			throw err;
		} finally {
			setSubmitting(false);
		}
	};

	const sendCode = async () => {
		setSubmitting(true);
		setError(null);
		try {
			await apiClient.startConfirm(selected.name);
			setCodeSent(true);
		} catch (err: any) {
			setError(err?.message || t('core:auth.code_send_failed'));
		} finally {
			setSubmitting(false);
		}
	};

	/** A redirect method: go to the provider, which signs the user in again and comes back here. */
	const goToProvider = async () => {
		setSubmitting(true);
		setError(null);
		try {
			const url = await apiClient.startRedirectConfirm(
				selected.name,
				window.location.pathname + window.location.search,
			);
			window.location.assign(url);
		} catch (err: any) {
			setError(err?.message || t('core:auth.verification_failed'));
			setSubmitting(false);
		}
	};

	const ChallengeComponent = selected.challengeType ? registry[selected.challengeType] : undefined;
	const isPassword = selected.name === 'password';

	return (
		<div className="fixed inset-0 z-[95] flex items-center justify-center p-4">
			<div className="absolute inset-0 bg-black/50" onClick={() => onDone(false)} aria-hidden="true" />
			<div
				ref={panel}
				tabIndex={-1}
				role="dialog"
				aria-modal="true"
				aria-label={t('core:auth.confirm_title')}
				className="focus:outline-none relative w-full max-w-md rounded-lg border border-border bg-raised p-6 shadow-soft-lg">
				<div className="mb-4 flex items-start gap-4">
					<div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-text">
						<ShieldCheck className="h-5 w-5" />
					</div>
					<div className="min-w-0 flex-1">
						<h3 className="text-base font-semibold text-fg">{t('core:auth.confirm_title')}</h3>
						<p className="mt-1.5 text-sm text-fg-secondary">{t('core:auth.confirm_message')}</p>
					</div>
				</div>

				{methods.length > 1 && (
					<div className="mb-4 flex flex-wrap gap-2" role="tablist">
						{methods.map(method => (
							<Button
								key={method.name}
								type="button"
								size="sm"
								role="tab"
								aria-selected={method.name === selected.name}
								variant={method.name === selected.name ? 'primary' : 'secondary'}
								onClick={() => choose(method)}>
								{methodLabel(method, t)}
							</Button>
						))}
					</div>
				)}

				{selected.redirect ? (
					<div className="space-y-4">
						{error && <ErrorAlert message={error} onDismiss={() => setError(null)} />}
						<p className="text-sm text-fg-secondary">{t('core:auth.confirm_redirect_hint')}</p>
						<Button type="button" className="w-full" loading={submitting} onClick={goToProvider}>
							{methodLabel(selected, t)}
						</Button>
					</div>
				) : ChallengeComponent ? (
					<ChallengeComponent
						onSubmit={async payload => {
							await submit(payload);
						}}
						onCancel={() => onDone(false)}
						error={error}
						errorCode={errorCode}
						submitting={submitting}
					/>
				) : (
					<form
						className="space-y-4"
						onSubmit={event => {
							event.preventDefault();
							submit(isPassword ? { password: secret } : { code: secret.trim() }).catch(() => undefined);
						}}>
						{error && <ErrorAlert message={error} onDismiss={() => setError(null)} />}
						{!isPassword && !codeSent ? (
							<Button type="button" className="w-full" loading={submitting} onClick={sendCode}>
								{t('core:auth.send_code')}
							</Button>
						) : (
							<>
								<div className="space-y-2">
									<Label htmlFor="kratos-confirm-secret" required>
										{isPassword ? t('core:auth.password') : t('core:auth.code')}
									</Label>
									<Input
										id="kratos-confirm-secret"
										type={isPassword ? 'password' : 'text'}
										inputMode={isPassword ? undefined : 'numeric'}
										autoComplete={isPassword ? 'current-password' : 'one-time-code'}
										required
										autoFocus
										value={secret}
										onChange={event => setSecret(event.target.value)}
									/>
								</div>
								<Button type="submit" className="w-full" loading={submitting}>
									{t('core:auth.confirm_submit')}
								</Button>
							</>
						)}
					</form>
				)}

				<div className="mt-4 flex justify-end">
					<Button type="button" variant="ghost" onClick={() => onDone(false)}>
						{t('core:common.cancel')}
					</Button>
				</div>
			</div>
		</div>
	);
}

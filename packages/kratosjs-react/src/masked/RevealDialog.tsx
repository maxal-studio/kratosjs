import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { SerializedForm } from '@maxal_studio/kratosjs';
import { FormRenderer } from '../FormRenderer';
import { ErrorAlert } from '../components/ui/ErrorAlert';
import { FieldIdPrefixContext } from '../hooks/useFieldId';
import { useEscape } from '../hooks/useEscape';
import { translate } from '../i18n/activeLocale';

const FOCUSABLE =
	'input:not([type="hidden"]), textarea, select, button, a[href], [tabindex="0"], [contenteditable="true"]';

/**
 * What a reveal asks for first (`reveal: { form }`). Drawn on the page's body: the masked value can
 * be in a table row or inside an edit form, which must not get this form's clicks, keys or submit
 * (React's events cross a portal).
 */
export function RevealDialog({
	title,
	form,
	apiBaseUrl,
	onSubmit,
	onClose,
}: {
	title: string;
	form: SerializedForm;
	apiBaseUrl?: string;
	/** Reveals with the form's data; a rejection is shown in the dialog. */
	onSubmit: (formData: Record<string, any>) => Promise<void>;
	onClose: () => void;
}) {
	const panel = useRef<HTMLDivElement>(null);
	const [error, setError] = useState('');
	const id = useId();
	useEscape(true, onClose);

	// The first field gets the focus, and the button that opened the dialog gets it back
	useEffect(() => {
		const before = document.activeElement as HTMLElement | null;
		const fields = panel.current?.querySelector('form')?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [];
		([...fields].find(isReachable) ?? panel.current)?.focus();
		return () => before?.focus?.();
	}, []);

	const keepFocus = (event: React.KeyboardEvent) => {
		if (event.key !== 'Tab') return;
		const reachable = [...(panel.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(isReachable);
		const [first, last] = [reachable[0], reachable[reachable.length - 1]];
		const at = document.activeElement;
		if (event.shiftKey ? at === first || at === panel.current : at === last) {
			event.preventDefault();
			(event.shiftKey ? last : first)?.focus();
		}
	};

	const stop = (event: React.SyntheticEvent) => event.stopPropagation();
	return createPortal(
		<div className="fixed inset-0 z-[85] overflow-y-auto" onClick={stop} onDoubleClick={stop} onSubmit={stop}>
			<div className="fixed inset-0 bg-black/50" onClick={onClose} aria-hidden="true" />
			<div className="flex min-h-full items-center justify-center p-4">
				<div
					ref={panel}
					role="dialog"
					aria-modal="true"
					aria-labelledby={`${id}title`}
					tabIndex={-1}
					onKeyDown={keepFocus}
					className="relative w-full max-w-md rounded-lg border border-border bg-raised p-6 text-left shadow-soft-lg focus:outline-none">
					<h3 id={`${id}title`} className="mb-4 text-base font-semibold text-fg">
						{title}
					</h3>
					{error && <ErrorAlert className="mb-4" message={error} onDismiss={() => setError('')} />}
					<FieldIdPrefixContext.Provider value={id}>
						<FormRenderer
							schema={form}
							apiBaseUrl={apiBaseUrl}
							operation="create"
							submitLabel={translate('core:masked.reveal')}
							onCancel={onClose}
							onSubmit={async formData => {
								setError('');
								try {
									await onSubmit(formData);
								} catch (err: any) {
									setError(err?.message || translate('core:masked.failed'));
								}
							}}
						/>
					</FieldIdPrefixContext.Provider>
				</div>
			</div>
		</div>,
		document.body,
	);
}

/** Whether Tab stops at an element. */
const isReachable = (element: HTMLElement) =>
	element.tabIndex >= 0 && !(element as HTMLInputElement).disabled && !element.closest('[hidden], [inert]');

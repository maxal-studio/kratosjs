import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SerializedForm } from '@maxal_studio/kratosjs';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { revealField } from '../api/resourceApi';
import { useToast } from '../components/ui/Toast';
import { translate } from '../i18n/activeLocale';
import { cn } from '../utils/classNames';
import { RevealDialog } from './RevealDialog';
import { useMaskedRecord, type MaskedFlag, type MaskedResource } from './MaskedRecord';

export interface MaskedValueProps {
	/** The mask the server sent instead of the value. */
	mask: string;
	/** The property's name. */
	field: string;
	/** What the field is called on screen, for the button's name. */
	label?: string;
	masked: MaskedFlag;
	/** The record's key; default: the record of the surrounding form or view. */
	recordId?: string | number;
	className?: string;
}

/**
 * A masked value (`static maskedFields`). When the user may reveal it, an eye button asks the
 * server for the value and shows it for the time the server allows. The value lives in this
 * component only: hiding it, the end of the time and leaving the page all forget it.
 */
export function MaskedValue({ mask, field, label, masked, recordId, className }: MaskedValueProps) {
	const target = useMaskedRecord();
	const id = recordId ?? target.recordId;
	const reveal = masked !== true && masked?.reveal;
	if (!reveal || id === undefined || id === '' || !target.apiBaseUrl || !target.resource) {
		return <span className={className}>{mask}</span>;
	}
	return (
		<RevealableValue
			// Another record in the same place starts masked
			key={`${target.resource}/${id}/${field}`}
			mask={mask}
			field={field}
			label={label ?? field}
			target={{ ...target, recordId: id }}
			form={reveal.form}
			className={className}
		/>
	);
}

function RevealableValue({
	mask,
	field,
	label,
	target,
	form,
	className,
}: {
	mask: string;
	field: string;
	label: string;
	target: MaskedResource;
	/** What the user fills in before the value is shown. */
	form?: SerializedForm;
	className?: string;
}) {
	const toast = useToast();
	const [shown, setShown] = useState<{ value: string; until: number } | null>(null);
	const [secondsLeft, setSecondsLeft] = useState(0);
	const [loading, setLoading] = useState(false);
	const [asking, setAsking] = useState(false);
	// Closing the dialog gives up what it asked for, also when the answer is on its way
	const attempt = useRef(0);
	const mounted = useRef(true);

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const hide = useCallback(() => setShown(null), []);

	// The clock decides, not the number of ticks: a tab in the background ticks slowly
	useEffect(() => {
		if (!shown) return;
		const tick = () => {
			const left = Math.ceil((shown.until - Date.now()) / 1000);
			if (left <= 0) hide();
			else setSecondsLeft(left);
		};
		tick();
		const timer = setInterval(tick, 1000);
		document.addEventListener('visibilitychange', tick);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', tick);
		};
	}, [shown, hide]);

	const reveal = async (formData?: Record<string, any>) => {
		const mine = ++attempt.current;
		const asked = [target.apiBaseUrl!, target.resource!, target.recordId!, field] as const;
		const { value, expiresIn } = await (formData ? revealField(...asked, formData) : revealField(...asked));
		if (!mounted.current || mine !== attempt.current) return;
		setShown({ value: value === null ? '' : String(value), until: Date.now() + expiresIn * 1000 });
	};
	const show = async () => {
		setLoading(true);
		try {
			await reveal();
		} catch (error: any) {
			if (mounted.current) toast.error(error?.message || translate('core:masked.failed'));
		} finally {
			if (mounted.current) setLoading(false);
		}
	};

	const action = translate(shown ? 'core:masked.hide' : 'core:masked.show', { label });
	return (
		<span className={cn('inline-flex max-w-full items-center gap-1.5', className)}>
			<span className="min-w-0 truncate" aria-live="polite">
				{shown ? shown.value : mask}
			</span>
			<button
				type="button"
				onClick={event => {
					event.stopPropagation();
					if (shown) hide();
					else if (form) setAsking(true);
					else if (!loading) void show();
				}}
				aria-label={action}
				aria-busy={loading || undefined}
				aria-haspopup={form && !shown ? 'dialog' : undefined}
				title={action}
				className="inline-flex h-6 shrink-0 items-center gap-1 rounded px-1 text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
				{loading ? (
					<Loader2 size={14} className="animate-spin" aria-hidden />
				) : shown ? (
					<EyeOff size={14} aria-hidden />
				) : (
					<Eye size={14} aria-hidden />
				)}
				{shown && (
					<span className="text-xs tabular-nums" aria-hidden>
						{translate('core:masked.seconds', { seconds: secondsLeft })}
					</span>
				)}
			</button>
			{form && asking && (
				<RevealDialog
					title={action}
					form={form}
					apiBaseUrl={target.apiBaseUrl}
					onClose={() => {
						attempt.current++;
						setAsking(false);
					}}
					onSubmit={async formData => {
						await reveal(formData);
						if (mounted.current) setAsking(false);
					}}
				/>
			)}
		</span>
	);
}

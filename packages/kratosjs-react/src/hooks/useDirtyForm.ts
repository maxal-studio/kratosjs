import { useEffect, useRef } from 'react';
import type { UseFormReturn } from 'react-hook-form';
import { useStableCallback } from './useStableCallback';

/** The form's input as a text to compare. Nothing filled in is the same however a field writes it. */
function inputOf(values: Record<string, any>, ...more: unknown[]): string {
	return JSON.stringify([values, ...more], (_key, value) => {
		if (value === '' || value === null || value === '<p></p>' || Number.isNaN(value)) return undefined;
		// A number field holds a text once it is typed in
		if (typeof value === 'number') return String(value);
		if (!value || typeof value !== 'object') return value;
		if (Array.isArray(value)) return value.length > 0 ? value : undefined;
		return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
	});
}

/**
 * Reports when the form gets unsaved input, and when it has none again.
 *
 * Not react-hook-form's `isDirty`: that misses the fields which write with `setValue` (selects,
 * uploads, the editor), and counts what fields write themselves when they appear. The form is
 * compared with what it held when the user first did something in it.
 * @param changing - The masked fields that are being changed: unsaved input, even while empty
 */
export function useDirtyForm(
	form: UseFormReturn<any>,
	changing: ReadonlySet<string>,
	onDirtyChange?: (dirty: boolean) => void,
) {
	const reports = onDirtyChange !== undefined;
	const report = useStableCallback((dirty: boolean) => onDirtyChange?.(dirty));
	const saved = useRef<string | null>(null);
	const isDirty = useRef(false);
	/** What fields hold beside their value (`usePendingInput`) */
	const pending = useRef(new Map<string, string>());
	const current = () =>
		reports ? inputOf(form.getValues(), [...changing].sort(), Object.fromEntries(pending.current)) : null;

	const check = useStableCallback(() => {
		const dirty = saved.current !== null && current() !== saved.current;
		if (dirty === isDirty.current) return;
		isDirty.current = dirty;
		report(dirty);
	});

	useEffect(() => {
		if (!reports) return;
		const subscription = form.watch(() => check());
		return () => {
			subscription.unsubscribe();
			// The input is gone with the form
			if (isDirty.current) report(false);
			isDirty.current = false;
		};
	}, [reports, form.watch]);
	useEffect(check, [changing]);

	/** The user does something in the form (heard before the fields hear of it). */
	const onUse = () => {
		saved.current ??= current();
	};
	const setPending = useStableCallback((name: string, input: string | undefined) => {
		if (input === undefined) pending.current.delete(name);
		else pending.current.set(name, input);
		check();
	});
	return {
		setPending,
		/** For the `<form>` */
		listeners: {
			onPointerDownCapture: onUse,
			onClickCapture: onUse,
			onKeyDownCapture: onUse,
			onInputCapture: onUse,
			onChangeCapture: onUse,
			onPasteCapture: onUse,
			onDropCapture: onUse,
		},
		/** The input as it is now, for `settle` once it is saved. */
		current,
		/** This input is saved; `null`: the form is as new. */
		settle: (input: string | null) => {
			saved.current = input;
			check();
		},
	};
}

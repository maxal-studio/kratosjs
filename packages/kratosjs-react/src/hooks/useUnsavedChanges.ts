import { useCallback, useLayoutEffect } from 'react';
import { useConfirm } from '../components/ui/ConfirmDialog';
import { translate } from '../i18n/activeLocale';

/** The open drawers with input that is not saved, by their place in the stack. */
const unsaved = new Set<{ depth: number }>();

const warn = (event: BeforeUnloadEvent) => event.preventDefault();

export const hasUnsavedChanges = () => unsaved.size > 0;

/** Tell the panel that the drawer at `depth` holds unsaved input. */
export function useUnsavedChanges(dirty: boolean, depth: number): void {
	// (in the same step as the drawer closes: a redirect may follow at once)
	useLayoutEffect(() => {
		if (!dirty) return;
		const entry = { depth };
		if (unsaved.size === 0) window.addEventListener('beforeunload', warn);
		unsaved.add(entry);
		return () => {
			unsaved.delete(entry);
			if (unsaved.size === 0) window.removeEventListener('beforeunload', warn);
		};
	}, [dirty, depth]);
}

/**
 * Asks before unsaved input is thrown away. `leave(depth, close)` closes at once when no drawer
 * from `depth` up holds any; `stay` is called when the user keeps them.
 */
export function useLeaveUnsaved(): (depth: number, close: () => void, stay?: () => void) => void {
	const confirm = useConfirm();
	return useCallback(
		(depth, close, stay) => {
			if (![...unsaved].some(entry => entry.depth >= depth)) return close();
			void confirm({
				title: translate('core:unsaved.title'),
				message: translate('core:unsaved.message'),
				confirmLabel: translate('core:unsaved.discard'),
				cancelLabel: translate('core:unsaved.keep'),
				danger: true,
			}).then(discard => {
				if (discard) close();
				else stay?.();
			});
		},
		[confirm],
	);
}

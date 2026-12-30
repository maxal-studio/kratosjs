import React, { ReactNode, useEffect, useId, useRef } from 'react';
import { X, ArrowLeft, Copy, Check } from 'lucide-react';
import { useEscape } from '../hooks/useEscape';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useLeaveUnsaved, useUnsavedChanges } from '../hooks/useUnsavedChanges';
import { cn } from '../utils/classNames';
import { ModalBreadcrumb } from './ModalBreadcrumb';
import { PillIconButton } from './ui/PillButton';
import { translate } from '../i18n/activeLocale';
import { Slot } from '../slots/Slot';

export interface ModalDrawerProps {
	isOpen: boolean;
	onClose: () => void;
	title: string | ReactNode;
	children: ReactNode;
	depth?: number;
	onCloseAll?: () => void;
	width?: string;
	onCopyUrl?: () => void;
	urlCopied?: boolean;
	/** Optional pinned footer (e.g. form buttons) */
	footer?: ReactNode;
	/**
	 * When true (default), clicking the backdrop of a stacked modal closes the whole
	 * stack (onCloseAll). Set false so the backdrop closes only this modal (onClose) —
	 * used for action modals, whose onClose is the only path that tears down their state.
	 */
	backdropClosesAll?: boolean;
	/** Whether its form holds input that is not saved: closing it asks first */
	unsaved?: boolean;
}

/** The page below open drawers does not scroll, until the last one is closed. */
let openDrawers = 0;
let pageOverflow = '';
function lockPageScroll(): () => void {
	if (openDrawers++ === 0) {
		pageOverflow = document.body.style.overflow;
		document.body.style.overflow = 'hidden';
	}
	return () => {
		if (--openDrawers === 0) document.body.style.overflow = pageOverflow;
	};
}

export function ModalDrawer({
	isOpen,
	onClose,
	title,
	children,
	depth = 0,
	onCloseAll,
	onCopyUrl,
	urlCopied,
	footer,
	backdropClosesAll = true,
	unsaved = false,
}: ModalDrawerProps) {
	useEffect(() => (isOpen ? lockPageScroll() : undefined), [isOpen]);
	useUnsavedChanges(isOpen && unsaved, depth);
	const leave = useLeaveUnsaved();
	const close = () => leave(depth, onClose);
	const closeAll = onCloseAll && (() => leave(0, onCloseAll));
	useEscape(isOpen, close);
	const panel = useRef<HTMLDivElement>(null);
	const titleId = useId();
	useFocusTrap(panel, isOpen);

	if (!isOpen) return null;

	const zIndex = 50 + depth;

	// Titles carry record data (e.g. "Editing {title}"), so they are always text, never HTML.
	const renderTitle = () => title;

	return (
		<div className="fixed inset-0" style={{ zIndex }}>
			<div
				className={cn('absolute inset-0 transition-opacity', depth === 0 && 'bg-black/40 backdrop-blur-[2px]')}
				onClick={backdropClosesAll ? (closeAll ?? close) : close}
				aria-hidden
			/>

			<div
				ref={panel}
				tabIndex={-1}
				className={cn(
					'focus:outline-none fixed inset-y-0 right-0 flex h-full w-full flex-col border-border bg-surface transition-transform duration-300 ease-out md:w-1/2 md:max-w-2xl md:border-l',
					'shadow-soft-lg',
				)}
				onClick={e => e.stopPropagation()}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}>
				{/* Header — matches app header height and tone */}
				<div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border/60 bg-base/80 px-4 backdrop-blur-sm">
					<div className="flex min-w-0 flex-1 items-center gap-2">
						<PillIconButton
							variant="ghost"
							onClick={close}
							aria-label={translate('core:modal.close')}
							title={translate('core:modal.close')}>
							<ArrowLeft className="h-4 w-4" />
						</PillIconButton>

						<h2 id={titleId} className="truncate text-base font-semibold text-fg">
							{renderTitle()}
						</h2>
					</div>

					<div className="flex shrink-0 items-center gap-1">
						<Slot name="modal.headerActions" as="div" className="flex items-center gap-1 empty:hidden" />
						{onCopyUrl && (
							<PillIconButton
								variant="ghost"
								active={urlCopied}
								onClick={onCopyUrl}
								aria-label={translate('core:common.copy_url')}
								title={translate('core:common.copy_url')}
								className={urlCopied ? 'text-success-text' : undefined}>
								{urlCopied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
							</PillIconButton>
						)}
						{depth > 0 && closeAll && (
							<PillIconButton
								variant="danger"
								onClick={closeAll}
								aria-label={translate('core:modal.close_all')}
								title={translate('core:modal.close_all')}>
								<X className="h-4 w-4" />
							</PillIconButton>
						)}
					</div>
				</div>

				<ModalBreadcrumb />

				<div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-surface p-4">{children}</div>

				{/* Pinned footer: the `footer` prop and/or the `modal.footer` slot.
				    `empty:hidden` collapses the bar when neither contributes. */}
				<div className="shrink-0 border-t border-border/60 bg-base/50 px-4 py-3 empty:hidden sm:px-6 sm:py-4">
					{footer}
					<Slot name="modal.footer" as="div" className="mt-2 first:mt-0 empty:hidden" />
				</div>
			</div>
		</div>
	);
}

import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '../../utils/classNames';
import { layerRootOf } from '../../utils/layerRoot';
import { PillIconButton } from '../../components/ui/PillButton';
import { useEscape } from '../../hooks/useEscape';
import { useFocusTrap } from '../../hooks/useFocusTrap';

const GAP = 8;
const MARGIN = 16;

export interface ToolbarPopoverProps {
	/** The button it opens from */
	anchor: React.RefObject<HTMLElement | null>;
	title: string;
	closeLabel: string;
	onClose: () => void;
	/** Static width class for screens from `sm` up */
	widthClass: string;
	children: React.ReactNode;
	footer: React.ReactNode;
}

/** Below the button, or above it where there is more room: never taller than the window lets it. */
function placeAt(anchor: HTMLElement | null): React.CSSProperties {
	const rect = anchor?.getBoundingClientRect();
	// On a phone the classes centre it
	if (!rect || window.innerWidth < 640) return {};
	const below = window.innerHeight - rect.bottom;
	const opensDown = below >= rect.top;
	return {
		right: Math.max(MARGIN, document.documentElement.clientWidth - rect.right),
		...(opensDown ? { top: rect.bottom + GAP } : { bottom: window.innerHeight - rect.top + GAP }),
		maxHeight: (opensDown ? below : rect.top) - GAP - MARGIN,
	};
}

/**
 * A panel that opens from a button of the table's toolbar. It is mounted outside the table, which
 * would cut it off when the list is short.
 */
export function ToolbarPopover({
	anchor,
	title,
	closeLabel,
	onClose,
	widthClass,
	children,
	footer,
}: ToolbarPopoverProps) {
	const panel = useRef<HTMLDivElement>(null);
	const titleId = useId();
	const [place, setPlace] = useState(() => placeAt(anchor.current));
	useEscape(true, onClose);
	useFocusTrap(panel, true);

	useEffect(() => {
		const update = (event: Event) => {
			// Its own content scrolls without moving the button
			if (event.target instanceof Node && panel.current?.contains(event.target)) return;
			setPlace(placeAt(anchor.current));
		};
		window.addEventListener('scroll', update, true);
		window.addEventListener('resize', update);
		return () => {
			window.removeEventListener('scroll', update, true);
			window.removeEventListener('resize', update);
		};
	}, []);

	return createPortal(
		<>
			<div className="fixed inset-0 z-[60]" onClick={onClose} aria-hidden="true" />
			<div
				ref={panel}
				tabIndex={-1}
				role="dialog"
				aria-modal="true"
				aria-labelledby={titleId}
				style={place}
				className={cn(
					'fixed z-[61] flex flex-col overflow-hidden rounded-xl border border-border bg-raised p-4 shadow-soft-lg focus:outline-none',
					'max-sm:inset-x-4 max-sm:top-1/2 max-sm:max-h-[80vh] max-sm:-translate-y-1/2',
					widthClass,
				)}>
				<div className="mb-4 flex shrink-0 items-center justify-between">
					<h3 id={titleId} className="text-sm font-semibold text-fg">
						{title}
					</h3>
					<PillIconButton variant="ghost" aria-label={closeLabel} title={closeLabel} onClick={onClose}>
						<X className="h-4 w-4" />
					</PillIconButton>
				</div>

				{/* The padding keeps the focus rings inside the scrolling area */}
				<div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-1">{children}</div>

				<div className="mt-4 flex shrink-0 items-center justify-between gap-2 border-t border-border pt-4">
					{footer}
				</div>
			</div>
		</>,
		layerRootOf(anchor.current),
	);
}

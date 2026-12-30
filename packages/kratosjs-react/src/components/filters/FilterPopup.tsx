import React, { useEffect, useRef } from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '../../utils/classNames';
import { useEscape } from '../../hooks/useEscape';
import { useFocusTrap } from '../../hooks/useFocusTrap';

export interface FilterPopupProps {
	/** The filter's name */
	label: string;
	/** What is chosen, or a placeholder */
	text: string;
	/** How many values are applied (0: the filter is not active) */
	count: number;
	isOpen: boolean;
	onToggle: () => void;
	onClose: () => void;
	/** Expand in place instead of a popup (inside the filters panel) */
	embedded: boolean;
	/** Where the popup stands and how big it may be */
	popupClassName: string;
	children: React.ReactNode;
}

/** The button of a filter with several inputs, and what it opens. */
export function FilterPopup({
	label,
	text,
	count,
	isOpen,
	onToggle,
	onClose,
	embedded,
	popupClassName,
	children,
}: FilterPopupProps) {
	const button = useRef<HTMLButtonElement>(null);
	const popup = useRef<HTMLDivElement>(null);
	useEscape(isOpen, onClose);
	useFocusTrap(popup, isOpen && !embedded);

	// Closed from inside: the focused control is gone, go back to the button
	useEffect(() => {
		if (!isOpen || !embedded) return;
		return () => {
			if (document.activeElement === document.body) button.current?.focus();
		};
	}, [isOpen, embedded]);

	return (
		<div className="relative">
			<button
				ref={button}
				onClick={onToggle}
				type="button"
				aria-label={`${label}: ${text}`}
				aria-expanded={isOpen}
				aria-haspopup={embedded ? undefined : 'dialog'}
				className={cn(
					'relative w-full h-10 px-3 text-sm text-left rounded-lg border transition-colors',
					'bg-input text-fg',
					'focus:outline-none focus:ring-2 focus:ring-ring focus:border-accent',
					count > 0 ? 'pr-16 ring-2 ring-ring border-accent' : 'pr-10 border-input-border',
				)}>
				<span className="block truncate">{text}</span>
				<span className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-1">
					{count > 0 && (
						<span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 text-xs font-bold text-accent-fg bg-accent rounded-full">
							{count}
						</span>
					)}
					<ChevronDown className="w-4 h-4 text-fg-secondary" />
				</span>
			</button>

			{isOpen && (
				<>
					{!embedded && <div className="fixed inset-0 z-[60]" onClick={onClose} aria-hidden="true" />}

					<div
						ref={popup}
						tabIndex={embedded ? undefined : -1}
						role={embedded ? 'group' : 'dialog'}
						aria-modal={embedded ? undefined : true}
						aria-label={label}
						className={cn(
							'flex flex-col overflow-hidden border border-border bg-surface focus:outline-none',
							embedded ? 'mt-2 rounded-xl' : 'z-[70] rounded-lg shadow-xl',
							!embedded && popupClassName,
						)}>
						{children}
					</div>
				</>
			)}
		</div>
	);
}

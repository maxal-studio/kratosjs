import React from 'react';
import { cn } from '../../utils/classNames';

export interface ViewFieldWrapperProps {
	label?: string;
	children: React.ReactNode;
	className?: string;
}

/**
 * Wrapper component for consistent view mode field styling
 * Provides label/value layout with consistent spacing and typography
 */
export function ViewFieldWrapper({ label, children, className }: ViewFieldWrapperProps) {
	return (
		// Side by side only where there is room: not on a phone, nor in a narrow column of a group
		<div className={cn('@container pb-2', className)}>
			<div className="grid grid-cols-1 gap-x-4 gap-y-0.5 @sm:grid-cols-3">
				{label && <div className="min-w-0 break-words font-medium text-fg-secondary">{label}:</div>}
				<div
					className={cn(
						'min-w-0 [overflow-wrap:anywhere] text-fg',
						label ? '@sm:col-span-2' : '@sm:col-span-3',
					)}>
					{children || children === 0 ? children : <span className="text-fg-secondary">-</span>}
				</div>
			</div>
		</div>
	);
}

import React, { useEffect, useId, useRef } from 'react';
import { Minus } from 'lucide-react';
import { cn } from '../utils/classNames';

interface CheckboxProps {
	checked: boolean;
	onChange: (checked: boolean) => void;
	id?: string;
	className?: string;
	disabled?: boolean;
	/** Some, not all, of what the box stands for is chosen */
	indeterminate?: boolean;
	/** The box's name when no text stands next to it */
	'aria-label'?: string;
	/** Text next to the box: its label */
	children?: React.ReactNode;
}

export function Checkbox({
	checked,
	onChange,
	id,
	className,
	disabled,
	indeterminate = false,
	'aria-label': ariaLabel,
	children,
}: CheckboxProps) {
	const ownId = useId();
	const checkboxId = id || ownId;
	const input = useRef<HTMLInputElement>(null);

	// Only a property of the element, there is no attribute for it
	useEffect(() => {
		if (input.current) input.current.indeterminate = indeterminate;
	}, [indeterminate]);

	return (
		<label
			htmlFor={checkboxId}
			className={cn(
				'relative flex items-center cursor-pointer select-none',
				disabled && 'cursor-not-allowed opacity-50',
				className,
			)}>
			<input
				ref={input}
				id={checkboxId}
				type="checkbox"
				checked={checked}
				onChange={e => onChange(e.target.checked)}
				disabled={disabled}
				aria-label={ariaLabel}
				className="peer sr-only"
			/>
			<span
				className={cn(
					'w-4 h-4 shrink-0 rounded border transition-colors flex items-center justify-center',
					checked || indeterminate
						? 'bg-accent border-accent text-accent-fg'
						: cn('border-input-border bg-input', !disabled && 'hover:bg-hover'),
					'peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-surface',
				)}>
				{checked ? (
					<svg
						className="w-3 h-3"
						fill="none"
						strokeLinecap="round"
						strokeLinejoin="round"
						strokeWidth="2.5"
						viewBox="0 0 24 24"
						stroke="currentColor">
						<path d="M5 13l4 4L19 7" />
					</svg>
				) : (
					indeterminate && <Minus className="h-3 w-3" strokeWidth={3} />
				)}
			</span>
			{children}
		</label>
	);
}

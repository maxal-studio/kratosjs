import React from 'react';
import { cn } from '../../utils/classNames';

interface PreviewButtonProps {
	/** What it opens, for screen readers */
	name: string;
	/** Without it the picture is plain, not a button */
	onClick?: () => void;
	className?: string;
	style?: React.CSSProperties;
	children: React.ReactNode;
}

/** A cell's picture, video or audio: a button when a click opens it. */
export function PreviewButton({ name, onClick, className, style, children }: PreviewButtonProps) {
	if (!onClick) {
		return (
			<span className={className} style={style}>
				{children}
			</span>
		);
	}
	return (
		<button
			type="button"
			aria-label={name}
			onClick={onClick}
			style={style}
			className={cn(
				'cursor-pointer transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-surface',
				className,
			)}>
			{children}
		</button>
	);
}

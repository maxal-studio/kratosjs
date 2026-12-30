import React from 'react';
import { HintDisplay } from './HintDisplay';
import type { FieldProps } from '../../types';

interface FieldMessagesProps extends Pick<FieldProps, 'helperText' | 'hint' | 'hintIcon' | 'hintColor'> {
	error?: { message?: unknown };
	/** From `useFieldA11y().messages` */
	errorId: string;
	helpId: string;
}

/** What is said below a form field: its error, else its hint, and its helper text. */
export function FieldMessages({ error, errorId, helpId, helperText, hint, hintIcon, hintColor }: FieldMessagesProps) {
	return (
		<>
			{error && (
				<p id={errorId} className="mt-1 text-sm text-danger-text">
					{String(error.message ?? '')}
				</p>
			)}
			{(helperText || (hint && !error)) && (
				<div id={helpId}>
					{helperText && <p className="mt-1 text-sm text-fg-muted">{helperText}</p>}
					{!error && <HintDisplay hint={hint} hintIcon={hintIcon} hintColor={hintColor} />}
				</div>
			)}
		</>
	);
}

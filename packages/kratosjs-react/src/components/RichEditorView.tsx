import React from 'react';
import { SafeHtml } from './utils/SafeHtml';
import { ViewFieldWrapper } from './utils/ViewFieldWrapper';

/** Read-only rich text: sanitised HTML, no editor code needed. */
export function RichEditorView({ label, value }: { label?: string; value?: unknown }) {
	const htmlContent = value ? String(value) : '';
	return (
		<ViewFieldWrapper label={label}>
			{htmlContent ? (
				<SafeHtml className="prose prose-sm dark:prose-invert max-w-none text-fg" html={htmlContent} />
			) : (
				<span className="text-fg-secondary">-</span>
			)}
		</ViewFieldWrapper>
	);
}

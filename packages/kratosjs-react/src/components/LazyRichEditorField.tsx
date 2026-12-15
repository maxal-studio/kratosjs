import React, { lazy, Suspense } from 'react';
import { FieldProps } from '../types';
import { RichEditorView } from './RichEditorView';

// tiptap is the largest dependency of the admin client; load it only when a rich
// editor is actually edited.
const RichEditorField = lazy(() => import('./RichEditorField').then(m => ({ default: m.RichEditorField })));

/** Placeholder shown while the editor chunk loads. */
function EditorFallback({ label }: { label?: string }) {
	return (
		<div className="mb-4" role="status" aria-busy="true">
			{label && <div className="mb-1 text-sm font-medium text-fg">{label}</div>}
			<div className="h-40 animate-pulse rounded-lg border border-border bg-muted" />
		</div>
	);
}

/** The registry's `richEditor`: view mode renders immediately, edit mode loads tiptap. */
export function LazyRichEditorField(props: FieldProps) {
	if (props.mode === 'view') return <RichEditorView label={props.label} value={props.value} />;
	return (
		<Suspense fallback={<EditorFallback label={props.label} />}>
			<RichEditorField {...props} />
		</Suspense>
	);
}

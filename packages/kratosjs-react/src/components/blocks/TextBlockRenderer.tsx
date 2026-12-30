import React from 'react';
import type { SerializedTextBlock } from '@maxal_studio/kratosjs';
import { Icon } from '../utils/Icon';
import { cn } from '../../utils/classNames';
import { useOpenPage } from '../../navigation/leaveDrawers';
import { withPanelBase } from '../../utils/panelPath';

const TONES: Record<SerializedTextBlock['tone'], { box: string; mark: string; icon?: string }> = {
	neutral: { box: 'border-border bg-surface', mark: 'text-fg-secondary' },
	info: { box: 'border-accent/30 bg-accent-soft', mark: 'text-accent-text', icon: 'Info' },
	success: { box: 'border-success/30 bg-success-soft', mark: 'text-success-text', icon: 'CircleCheck' },
	warning: { box: 'border-warning/30 bg-warning-soft', mark: 'text-warning-text', icon: 'TriangleAlert' },
	danger: { box: 'border-danger/30 bg-danger-soft', mark: 'text-danger-text', icon: 'CircleAlert' },
};

/** A page's `TextBlock`: plain text in its tone, with the link it leads to. */
export function TextBlockRenderer({ block }: { block: SerializedTextBlock }) {
	const openPage = useOpenPage();
	const tone = TONES[block.tone] ?? TONES.neutral;
	const icon = block.icon ?? tone.icon;
	const { link } = block;
	const isOutside = link && !link.url.startsWith('/');

	return (
		<section className={cn('flex gap-3 rounded-xl border px-4 py-3.5', tone.box)}>
			{icon && (
				<span className={cn('mt-0.5 shrink-0', tone.mark)}>
					<Icon name={icon} size={18} />
				</span>
			)}
			<div className="min-w-0 flex-1 text-sm">
				{block.title && <h2 className="font-semibold text-fg">{block.title}</h2>}
				{block.subtitle && <p className="text-fg-secondary">{block.subtitle}</p>}
				{block.text && <p className="whitespace-pre-line break-words text-fg">{block.text}</p>}
				{link && (
					<a
						href={isOutside ? link.url : withPanelBase(link.url)}
						{...(isOutside ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
						onClick={event => {
							if (isOutside || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
							event.preventDefault();
							openPage(link.url);
						}}
						className="mt-1.5 inline-block font-medium text-accent-text underline underline-offset-2">
						{link.label}
					</a>
				)}
			</div>
		</section>
	);
}

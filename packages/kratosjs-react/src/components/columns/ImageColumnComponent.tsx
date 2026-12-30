import React, { useState } from 'react';
import { ColumnProps } from './TextColumnComponent';
import { formatValue } from '../../utils/tableFormatters';
import { cn } from '../../utils/classNames';
import { getColumnMediaDimensions } from '../../utils/columnMediaDimensions';
import { MediaPreviewModal } from '../utils/MediaPreviewModal';
import { PreviewButton } from './PreviewButton';
import { cellNameOf } from '../../table/rowKey';
import { DeeplinkWrapper } from './DeeplinkWrapper';
import { translate } from '../../i18n/activeLocale';
import { openInNewTab } from '../../utils/openExternal';

export function ImageColumnComponent({ column, record, rowName }: ColumnProps) {
	const [previewOpen, setPreviewOpen] = useState(false);
	const [previewUrl, setPreviewUrl] = useState<string>('');

	const rawValue = record[column.name];
	const value = rawValue;
	const hasDeeplink = !!column.deeplink;
	// Apply formatter if present (e.g., to extract nested property or prepend URL)
	const formattedValue = formatValue(rawValue, column, record);

	// Media values ({ key, url, variants }) show their thumbnail variant in the table;
	// `fullUrls` keeps the original for the preview / open-in-tab click.
	const thumbOf = (item: any) =>
		item && typeof item === 'object' ? (item.variants?.thumbnail?.url ?? item.url ?? item) : item;
	const fullOf = (item: any) => (item && typeof item === 'object' ? (item.url ?? item) : item);

	let imageUrl: string | string[] | null = null;
	let fullUrls: string | string[] | null = null;
	if (formattedValue) {
		if (Array.isArray(formattedValue)) {
			imageUrl = formattedValue.map(thumbOf);
			fullUrls = formattedValue.map(fullOf);
		} else {
			imageUrl = thumbOf(formattedValue);
			fullUrls = fullOf(formattedValue);
		}
	}

	if (!imageUrl) {
		imageUrl = fullUrls = column.defaultImageUrl;
	}

	if (!imageUrl) {
		return <span className="text-fg-secondary">{translate('core:file.no_image')}</span>;
	}

	const openImage = (url: string) => {
		if (column.clickAction === 'link') {
			openInNewTab(url);
		} else {
			// Default to preview
			setPreviewUrl(url);
			setPreviewOpen(true);
		}
	};

	const dimensions = getColumnMediaDimensions(column, 40);
	const isCircular = !!column.circular;
	const shape = isCircular ? 'rounded-full' : column.square ? 'rounded-none' : 'rounded';

	// Render single image helper
	const renderImage = (url: string, fullUrl: string = url, extraClasses: string = '', number?: number) => {
		const name = cellNameOf(column, rowName) + (number ? ` ${number}` : '');
		const image = (
			<PreviewButton
				name={name}
				// A deeplink handles the click itself
				onClick={column.clickable && !hasDeeplink ? () => openImage(fullUrl) : undefined}
				className={cn('inline-flex shrink-0 overflow-hidden align-middle', shape, extraClasses)}
				style={dimensions}>
				<img
					src={url}
					// The only content of a deeplink: its name
					alt={hasDeeplink ? name : ''}
					loading="lazy"
					decoding="async"
					className="h-full w-full object-cover"
				/>
			</PreviewButton>
		);

		// Wrap in deeplink if exists
		if (hasDeeplink) {
			return (
				<DeeplinkWrapper
					column={column}
					record={record}
					value={value}
					className="inline-block transition-opacity hover:opacity-80">
					{image}
				</DeeplinkWrapper>
			);
		}

		return image;
	};

	const preview = (
		<MediaPreviewModal
			isOpen={previewOpen}
			onClose={() => setPreviewOpen(false)}
			mediaUrl={previewUrl}
			mediaType="image"
			title={column.previewTitle as string | undefined}
		/>
	);

	// Handle arrays (stacked images)
	if (Array.isArray(imageUrl)) {
		const images = column.limit ? imageUrl.slice(0, column.limit) : imageUrl;

		if (column.stacked) {
			return (
				<>
					<div className="flex -space-x-2">
						{images.map((url, idx) => (
							<React.Fragment key={idx}>
								{renderImage(url, fullUrls?.[idx], 'ring-2 ring-surface', idx + 1)}
							</React.Fragment>
						))}
						{column.limit && imageUrl.length > column.limit && (
							<div
								className={`flex items-center justify-center bg-muted text-fg-secondary text-xs font-medium ring-2 ring-surface ${isCircular ? 'rounded-full' : 'rounded'}`.trim()}
								style={dimensions}>
								+{imageUrl.length - column.limit}
							</div>
						)}
					</div>
					{preview}
				</>
			);
		}

		return (
			<>
				<div className="flex gap-2">
					{images.map((url, idx) => (
						<React.Fragment key={idx}>{renderImage(url, fullUrls?.[idx], '', idx + 1)}</React.Fragment>
					))}
				</div>
				{preview}
			</>
		);
	}

	return (
		<>
			{renderImage(imageUrl, fullUrls as string)}
			{preview}
		</>
	);
}

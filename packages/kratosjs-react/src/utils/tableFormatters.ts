import { SerializedColumn } from '@maxal_studio/kratosjs';
import { executeSerializedFunction } from '../runtime/serializedFunctions';
import { getActiveLocale } from '../i18n/activeLocale';
import { dateOfDay } from './formatValue';

/**
 * Format a value based on column configuration
 * @param value - The cell value
 * @param column - The column configuration
 * @param row - The entire row data (optional, used by formatStateUsing function)
 */
export function formatValue(value: any, column: SerializedColumn, row?: Record<string, any>): any {
	// Only apply placeholder for null/undefined when there's no formatter
	if (value === null || value === undefined) {
		return null;
	}

	// Date formatting
	if (column.dateFormat) {
		const isDay = !['dateTime', 'time', 'since', 'until'].includes(column.dateFormat);
		const date = isDay ? dateOfDay(value) : new Date(value);
		if (isNaN(date.getTime())) return value;

		const locale = getActiveLocale();
		switch (column.dateFormat) {
			case 'date':
				return date.toLocaleDateString(locale);
			case 'dateTime':
				return date.toLocaleString(locale);
			case 'time':
				return date.toLocaleTimeString(locale);
			case 'since':
			case 'until':
				return getRelativeTime(date);
			default:
				return date.toLocaleDateString(locale);
		}
	}

	// Money formatting
	if (column.moneyFormat) {
		const raw = typeof value === 'number' ? value : parseFloat(value);
		if (isNaN(raw)) return value;
		const numValue = column.moneyDivideBy ? raw / column.moneyDivideBy : raw;
		const digits = column.moneyFractionDigits;
		let minimumFractionDigits = digits?.minimum;
		let maximumFractionDigits = digits?.maximum;
		// Intl throws when min > max (e.g. only a maximum of 0 against USD's minimum of 2)
		if (maximumFractionDigits !== undefined && minimumFractionDigits === undefined) {
			minimumFractionDigits = Math.min(2, maximumFractionDigits);
		}
		if (minimumFractionDigits !== undefined && maximumFractionDigits === undefined) {
			maximumFractionDigits = Math.max(2, minimumFractionDigits);
		}

		return new Intl.NumberFormat(getActiveLocale(), {
			style: 'currency',
			currency: column.moneyFormat || 'USD',
			...(minimumFractionDigits !== undefined ? { minimumFractionDigits } : {}),
			...(maximumFractionDigits !== undefined ? { maximumFractionDigits } : {}),
		}).format(numValue);
	}

	// Strip HTML by default; only skip when stripHtml is explicitly false.
	// column.stripHtml is true (default), false (explicit), or undefined (treated as true).
	const shouldStripHtml = column.stripHtml !== false;

	if (shouldStripHtml) {
		if (typeof value === 'string') {
			return stripHtml(value);
		}
		// Handle arrays - strip HTML from each string item
		if (Array.isArray(value)) {
			return value.map(item => (typeof item === 'string' ? stripHtml(item) : item));
		}
	}

	return value;
}

/** A day (`YYYY-MM-DD`) as the active locale writes it; anything else as it is. */
export function formatDay(day: string): string {
	const [, year, month, date] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) ?? [];
	// From its parts: `new Date(day)` is midnight UTC, the day before in the Americas
	return year ? new Date(+year, +month - 1, +date).toLocaleDateString(getActiveLocale()) : day;
}

/**
 * Strip HTML tags from a string
 * @param html - The HTML string to strip
 * @returns Plain text with HTML tags removed
 */
export function stripHtml(html: string): string {
	if (typeof html !== 'string') {
		return html;
	}

	// Parse in an inert document: assigning innerHTML to an element of the live document
	// would fetch `<img src>` and fire its onerror handler even while detached.
	if (typeof DOMParser === 'undefined') return html.replace(/<[^>]*>/g, '');
	return new DOMParser().parseFromString(html, 'text/html').body.textContent || '';
}

/**
 * Locale-aware relative time (e.g. "2 hours ago", "in 3 days"), using the active
 * locale via `Intl.RelativeTimeFormat`. The true signed delta (date − now) drives
 * direction, so past dates read "ago" and future dates read "in …".
 */
function getRelativeTime(date: Date): string {
	const deltaSec = Math.round((date.getTime() - Date.now()) / 1000);
	const abs = Math.abs(deltaSec);
	const rtf = new Intl.RelativeTimeFormat(getActiveLocale(), { numeric: 'auto' });

	const units: [Intl.RelativeTimeFormatUnit, number][] = [
		['year', 31536000],
		['month', 2592000],
		['week', 604800],
		['day', 86400],
		['hour', 3600],
		['minute', 60],
	];
	for (const [unit, secs] of units) {
		if (abs >= secs) return rtf.format(Math.round(deltaSec / secs), unit);
	}
	return rtf.format(0, 'second');
}

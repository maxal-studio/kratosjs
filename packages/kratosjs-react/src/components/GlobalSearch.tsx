import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Search, X, CornerDownLeft } from 'lucide-react';
import { Icon } from './utils/Icon';
import { cn } from '../utils/classNames';
import { authenticatedFetch } from '../api/authenticatedFetch';
import { useResourceModal } from '../contexts/ResourceModalContext';
import { Spinner } from './ui';
import { translate } from '../i18n/activeLocale';
import { usePanelMetadata } from '../contexts/PanelMetadataContext';
import { openLayers, useEscape } from '../hooks/useEscape';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useStableCallback } from '../hooks/useStableCallback';
import { currentUrl, useOpenPage } from '../navigation/leaveDrawers';
import {
	navigationElements,
	navItemIcon,
	navItemKey,
	navItemLabel,
	navItemPath,
	searchNavigation,
} from '../navigation/navigation';

export interface GlobalSearchResult {
	_id: string;
	title: string;
	featuredImage?: { url: string; key: string; bucket: string };
	record: Record<string, unknown>;
}

export interface GlobalSearchResourceResults {
	label: string;
	pluralLabel: string;
	icon?: string;
	results: GlobalSearchResult[];
}

export interface GlobalSearchProps {
	apiBaseUrl: string;
	/** Whether the user has resources whose records can be searched (default true) */
	recordsAvailable?: boolean;
	onResultClick?: (resourceSlug: string, recordId: string) => void;
}

/** Shortest text the server searches records for. */
const MIN_RECORD_QUERY = 2;

/** One line of the results: a page of the menu, or a record. */
interface Option {
	key: string;
	title: string;
	subtitle?: string;
	icon?: string;
	image?: string;
	open: () => void;
}

interface Section {
	key: string;
	label: string;
	options: Option[];
}

/** What the server answered, and for which text: older answers are not shown for a newer text. */
interface Records {
	query: string;
	results?: Record<string, GlobalSearchResourceResults>;
	failed?: boolean;
}

function KeyboardHint({ children }: { children: React.ReactNode }) {
	return (
		<kbd className="inline-flex min-w-[20px] items-center justify-center rounded border border-border bg-muted px-1.5 py-0.5 font-sans text-[10px] font-medium text-fg-secondary">
			{children}
		</kbd>
	);
}

const isMac = () => typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform);

/** The search at the top: finds pages of the menu at once, in the browser, and records on the server. */
export function GlobalSearch({ apiBaseUrl, recordsAvailable = true, onResultClick }: GlobalSearchProps) {
	const { openModal, modalStack } = useResourceModal();
	const { resources, pages } = usePanelMetadata();
	const openPage = useOpenPage();
	const [paletteOpen, setPaletteOpen] = useState(false);
	const [query, setQuery] = useState('');
	const [records, setRecords] = useState<Records>({ query: '' });
	const [selectedKey, setSelectedKey] = useState<string | null>(null);

	const id = useId();
	const paletteRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	const search = query.trim();
	const searchesRecords = recordsAvailable && search.length >= MIN_RECORD_QUERY;
	const answered = records.query === search;
	const loading = searchesRecords && !answered;
	const failed = searchesRecords && answered && records.failed === true;

	const changeQuery = (next: string) => {
		setQuery(next);
		setSelectedKey(null);
	};
	const closePalette = () => {
		setPaletteOpen(false);
		changeQuery('');
		setRecords({ query: '' });
	};

	useEscape(paletteOpen, closePalette);
	useFocusTrap(paletteRef, paletteOpen, () => inputRef.current);

	useEffect(() => {
		if (!paletteOpen || !searchesRecords) return;
		let current = true;
		const timer = setTimeout(async () => {
			let answer: Records;
			try {
				const response = await authenticatedFetch(
					`${apiBaseUrl}/global-search`,
					{
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ query: search }),
					},
					apiBaseUrl,
				);
				if (!response.ok) throw new Error(`The search answered ${response.status}`);
				answer = { query: search, results: await response.json() };
			} catch (error) {
				console.error('Error fetching search results:', error);
				answer = { query: search, failed: true };
			}
			if (current) setRecords(answer);
		}, 300);
		return () => {
			current = false;
			clearTimeout(timer);
		};
	}, [paletteOpen, searchesRecords, search, apiBaseUrl]);

	// Above a record's view the search may open; above a form or a question it would lose the input
	const mayOpen = () => openLayers() === modalStack.length && modalStack.every(modal => modal.mode === 'view');
	const onShortcut = useStableCallback((event: KeyboardEvent) => {
		if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
		event.preventDefault();
		if (paletteOpen) closePalette();
		else if (mayOpen()) setPaletteOpen(true);
	});
	useEffect(() => {
		document.addEventListener('keydown', onShortcut);
		return () => document.removeEventListener('keydown', onShortcut);
	}, [onShortcut]);

	const elements = useMemo(() => navigationElements(resources, pages), [resources, pages]);
	const sections: Section[] = [];
	const foundPages = searchNavigation(elements, search);
	if (foundPages.length > 0) {
		sections.push({
			key: 'pages',
			label: translate('core:search.pages'),
			options: foundPages.map(item => ({
				key: `page:${navItemKey(item)}`,
				title: navItemLabel(item),
				subtitle: item.navigationGroup,
				icon: navItemIcon(item),
				open: () => {
					closePalette();
					openPage(navItemPath(item));
				},
			})),
		});
	}
	if (searchesRecords && answered) {
		for (const [slug, { label, pluralLabel, icon, results }] of Object.entries(records.results ?? {})) {
			if (!results?.length) continue;
			sections.push({
				key: `records:${slug}`,
				label: pluralLabel,
				options: results.map(result => ({
					key: `record:${slug}:${result._id}`,
					title: result.title,
					subtitle: label,
					icon,
					image: result.featuredImage?.url,
					open: () => {
						closePalette();
						// Closing the record leads back to the page that is open now
						const origin = modalStack.length === 0 ? currentUrl() : undefined;
						openModal(slug, 'view', result._id, undefined, undefined, origin);
						onResultClick?.(slug, result._id);
					},
				})),
			});
		}
	}

	const options = sections.flatMap(section => section.options);
	// The first result is selected until the user chooses another, so Enter opens it
	const selected = options.find(option => option.key === selectedKey) ?? options[0];
	const optionId = (option: Option) => `${id}option-${option.key}`;

	useEffect(() => {
		listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
	}, [selected?.key]);

	const handleKeyDown = (event: React.KeyboardEvent) => {
		if (event.nativeEvent.isComposing) return; // Enter accepts a word of an input method
		if (event.key === 'Enter') {
			event.preventDefault();
			selected?.open();
			return;
		}
		const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
		if (step === 0) return;
		event.preventDefault();
		if (options.length === 0) return;
		const at = options.indexOf(selected) + step;
		setSelectedKey(options[(at + options.length) % options.length].key);
	};

	const placeholder = translate(recordsAvailable ? 'core:search.placeholder' : 'core:search.placeholder_pages');
	const empty = search !== '' && options.length === 0 && !loading && !failed;
	const status = loading
		? translate('core:search.searching')
		: failed
			? translate('core:search.failed')
			: empty
				? translate('core:search.no_results', { query: search })
				: search
					? translate('core:search.count', { count: options.length })
					: '';

	const palette = paletteOpen
		? createPortal(
				<div className="fixed inset-0 z-[100] flex items-start justify-center px-4 pt-[12vh] sm:pt-[15vh]">
					<div
						className="absolute inset-0 bg-black/45 backdrop-blur-md"
						onClick={closePalette}
						aria-hidden="true"
					/>

					<div
						ref={paletteRef}
						role="dialog"
						aria-modal="true"
						aria-label={placeholder}
						tabIndex={-1}
						className="relative w-full max-w-2xl overflow-hidden rounded-2xl border border-border/80 bg-surface/95 shadow-soft-lg backdrop-blur-xl focus:outline-none">
						<div className="flex items-center gap-3 border-b border-border px-4">
							<Search className="h-5 w-5 shrink-0 text-fg-muted" aria-hidden="true" />
							<input
								ref={inputRef}
								type="text"
								role="combobox"
								aria-expanded={options.length > 0}
								aria-controls={`${id}list`}
								aria-activedescendant={selected && optionId(selected)}
								aria-autocomplete="list"
								aria-label={placeholder}
								value={query}
								onChange={event => changeQuery(event.target.value)}
								onKeyDown={handleKeyDown}
								placeholder={placeholder}
								autoComplete="off"
								spellCheck={false}
								className="h-14 min-w-0 flex-1 bg-transparent text-base text-fg placeholder:text-fg-muted focus:outline-none"
							/>
							{loading && <Spinner size="sm" className="shrink-0 text-accent-text" />}
							{query && !loading && (
								<button
									type="button"
									onClick={() => {
										changeQuery('');
										inputRef.current?.focus();
									}}
									className="rounded-md p-1 text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									aria-label={translate('core:search.clear')}>
									<X className="h-4 w-4" />
								</button>
							)}
						</div>

						<div className="max-h-[min(420px,52vh)] overflow-y-auto">
							{!search && (
								<div className="px-4 py-8 text-center text-sm text-fg-secondary">
									{translate(
										recordsAvailable ? 'core:search.subtitle' : 'core:search.subtitle_pages',
									)}
								</div>
							)}

							<div
								ref={listRef}
								id={`${id}list`}
								role="listbox"
								aria-label={translate('core:search.results')}
								className={options.length > 0 ? 'py-2' : undefined}>
								{sections.map(section => (
									<div
										key={section.key}
										role="group"
										aria-label={section.label}
										className="mb-1 px-2 last:mb-0">
										<div
											aria-hidden="true"
											className="px-2 py-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-muted">
											{section.label}
										</div>
										{section.options.map(option => (
											<SearchOption
												key={option.key}
												id={optionId(option)}
												option={option}
												selected={option === selected}
												// (not mouseenter: the list also appears under a pointer at rest)
												onPoint={() => setSelectedKey(option.key)}
											/>
										))}
									</div>
								))}
							</div>

							{(loading || failed || empty) && (
								<div
									aria-hidden="true"
									className={cn(
										'flex items-center justify-center gap-2 px-4 text-center text-sm',
										options.length > 0 ? 'pb-4 pt-1' : 'py-10',
										failed ? 'text-danger-text' : 'text-fg-secondary',
									)}>
									{loading && <Spinner size="sm" className="text-accent-text" />}
									<span className="min-w-0 break-words">{status}</span>
								</div>
							)}
						</div>
						<div role="status" className="sr-only">
							{status}
						</div>

						<div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-2.5 text-[11px] text-fg-muted">
							<span className="inline-flex items-center gap-1.5">
								<KeyboardHint>↑↓</KeyboardHint>
								{translate('core:search.nav_navigate')}
							</span>
							<span className="inline-flex items-center gap-1.5">
								<KeyboardHint>↵</KeyboardHint>
								{translate('core:search.nav_open')}
							</span>
							<span className="inline-flex items-center gap-1.5">
								<KeyboardHint>esc</KeyboardHint>
								{translate('core:search.nav_close')}
							</span>
						</div>
					</div>
				</div>,
				document.body,
			)
		: null;

	return (
		<>
			<button
				type="button"
				onClick={() => setPaletteOpen(true)}
				aria-label={placeholder}
				className={cn(
					'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-input/60 transition-colors sm:hidden',
					'hover:border-border-strong hover:bg-hover',
					'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
				)}>
				<Search className="h-4 w-4 text-fg-muted" />
			</button>

			<button
				type="button"
				onClick={() => setPaletteOpen(true)}
				aria-keyshortcuts="Meta+K Control+K"
				className={cn(
					'hidden h-9 w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-input/60 px-3 text-left text-sm transition-colors sm:flex',
					'hover:border-border-strong hover:bg-hover',
					'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
				)}>
				<Search className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden="true" />
				<span className="min-w-0 flex-1 truncate text-fg-muted">{placeholder}</span>
				<kbd
					aria-hidden="true"
					className="ml-auto shrink-0 rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-fg-secondary">
					{isMac() ? '⌘K' : 'Ctrl K'}
				</kbd>
			</button>
			{palette}
		</>
	);
}

interface SearchOptionProps {
	id: string;
	option: Option;
	selected: boolean;
	onPoint: () => void;
}

function SearchOption({ id, option, selected, onPoint }: SearchOptionProps) {
	const { title, subtitle, icon, image, open } = option;
	return (
		<div
			id={id}
			role="option"
			aria-selected={selected}
			onMouseMove={selected ? undefined : onPoint}
			// (the focus stays in the input)
			onMouseDown={event => event.preventDefault()}
			onClick={open}
			className={cn(
				'flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors',
				selected ? 'bg-accent text-accent-fg' : 'text-fg',
			)}>
			{image ? (
				<div
					className={cn(
						'h-9 w-9 shrink-0 overflow-hidden rounded-lg',
						selected ? 'ring-1 ring-white/20' : 'bg-muted',
					)}>
					<img
						src={image}
						alt=""
						className="h-full w-full object-cover"
						onError={event => {
							event.currentTarget.style.display = 'none';
						}}
					/>
				</div>
			) : (
				<div
					className={cn(
						'flex h-9 w-9 shrink-0 items-center justify-center rounded-lg',
						selected ? 'bg-white/15 text-accent-fg' : 'bg-muted text-fg-muted',
					)}>
					{icon ? <Icon name={icon} className="h-4 w-4" /> : <Search className="h-4 w-4" />}
				</div>
			)}
			<div className="min-w-0 flex-1">
				<div className="truncate text-sm font-medium">{title}</div>
				{subtitle && (
					<p className={cn('truncate text-xs', selected ? 'text-accent-fg/90' : 'text-fg-muted')}>
						{subtitle}
					</p>
				)}
			</div>
			{selected && <CornerDownLeft className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />}
		</div>
	);
}

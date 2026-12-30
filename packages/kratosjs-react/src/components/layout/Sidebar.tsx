import React, { useEffect, useId, useMemo, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { ChevronDown, X } from 'lucide-react';
import { Icon } from '../utils/Icon';
import { cn } from '../../utils/classNames';
import { IconButton } from '../ui';
import { PanelBrandMark } from './PanelBrandMark';
import { translate } from '../../i18n/activeLocale';
import { Slot } from '../../slots/Slot';
import { useEscape } from '../../hooks/useEscape';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import {
	isNavItemActive,
	navigationElements,
	navItemIcon,
	navItemKey,
	navItemLabel,
	navItemPath,
	type NavItem,
} from '../../navigation/navigation';
import { useLeaveDrawers } from '../../navigation/leaveDrawers';
import { useNavigationGroups } from '../../navigation/useNavigationGroups';

export interface ResourceMetadata {
	slug: string;
	label: string;
	pluralLabel: string;
	icon?: string;
	navigationGroup?: string;
	navigationSort?: number;
	/** Extra words the search finds the entry by */
	navigationKeywords?: string[];
	hasForm: boolean;
	hasTable: boolean;
	hasActions: boolean;
	hidden?: boolean;
	badge?: string | number | null;
	badgeColor?: string;
}

export interface PageMetadata {
	slug: string;
	label: string;
	icon?: string;
	navigationGroup?: string;
	navigationSort?: number;
	/** Extra words the search finds the entry by */
	navigationKeywords?: string[];
	hidden?: boolean;
	badge?: string | number | null;
	badgeColor?: string;
}

export interface SidebarProps {
	panelTitle?: string;
	panelIcon?: string;
	panelFavicon?: string;
	resources: ResourceMetadata[];
	pages?: PageMetadata[];
	mobileOpen: boolean;
	onMobileClose: () => void;
	/** Groups that start closed, by name */
	collapsedGroups?: string[];
	/** Where this browser keeps the user's open and closed groups: one per panel and user */
	storageKey?: string;
}

function getBadgeClassName(color?: string): string {
	const base = 'inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10px] font-medium leading-none';

	if (!color || color.toLowerCase() === 'gray') {
		return `${base} bg-raised text-fg-secondary`;
	}

	const semantic: Record<string, string> = {
		blue: 'bg-accent-soft text-accent-text',
		green: 'bg-success-soft text-success-text',
		red: 'bg-danger-soft text-danger-text',
		yellow: 'bg-warning-soft text-warning-text',
	};

	const lower = color.toLowerCase();
	if (semantic[lower]) return `${base} ${semantic[lower]}`;
	return base;
}

function getBadgeStyle(color?: string): React.CSSProperties | undefined {
	if (!color || /^(blue|green|red|yellow|gray)$/i.test(color)) return undefined;
	return { backgroundColor: color, color: '#fff' };
}

/** The most urgent colour first; a colour of the app's own comes after yellow. */
const URGENCY = ['red', 'yellow', 'own', 'blue', 'green', 'gray'];
const DOTS: Record<string, string> = {
	red: 'bg-danger',
	yellow: 'bg-warning',
	blue: 'bg-accent',
	green: 'bg-success',
	gray: 'bg-fg-muted',
};

const hasBadge = (item: NavItem) => item.badge !== undefined && item.badge !== null && item.badge !== '';

/** What a closed group hides: a dot in the most urgent colour of its badges, their names for a screen reader. */
function GroupDot({ items }: { items: NavItem[] }) {
	const badged = items.filter(item => hasBadge(item) && String(item.badge) !== '0');
	if (badged.length === 0) return null;
	const rank = (item: NavItem) => {
		const color = item.badgeColor?.toLowerCase() ?? 'gray';
		return URGENCY.indexOf(color in DOTS ? color : 'own');
	};
	const [first] = [...badged].sort((a, b) => rank(a) - rank(b));
	const known = DOTS[first.badgeColor?.toLowerCase() ?? 'gray'];
	const names = badged.map(item => `${navItemLabel(item)}: ${item.badge}`).join(', ');
	return (
		<span className="inline-flex shrink-0" title={names}>
			<span
				className={cn('h-2 w-2 rounded-full', known)}
				style={known ? undefined : { backgroundColor: first.badgeColor }}
			/>
			<span className="sr-only">{` (${names})`}</span>
		</span>
	);
}

interface NavItemLinkProps {
	item: NavItem;
	isActive: boolean;
	onOpen: () => void;
}

function NavItemLink({ item, isActive, onOpen }: NavItemLinkProps) {
	return (
		<Link
			to={navItemPath(item)}
			aria-current={isActive ? 'page' : undefined}
			// (a click with a modifier opens a tab or window: this one stays as it is)
			onClick={event => {
				if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) onOpen();
			}}
			className={cn(
				'flex w-full items-center justify-between gap-2 rounded-full px-3 py-2 text-sm transition-colors',
				'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
				isActive
					? 'bg-raised font-medium text-fg shadow-soft-sm'
					: 'text-fg-secondary hover:bg-hover/70 hover:text-fg',
			)}>
			<span className="flex min-w-0 flex-1 items-center gap-2.5">
				<Icon
					name={navItemIcon(item)}
					className={cn('h-4 w-4 shrink-0', isActive ? 'text-fg' : 'text-fg-muted')}
				/>
				<span className="truncate" title={navItemLabel(item)}>
					{navItemLabel(item)}
				</span>
			</span>
			{hasBadge(item) && (
				<span className={getBadgeClassName(item.badgeColor)} style={getBadgeStyle(item.badgeColor)}>
					{String(item.badge)}
				</span>
			)}
		</Link>
	);
}

interface NavGroupProps {
	group: string;
	items: NavItem[];
	open: boolean;
	isActive: (item: NavItem) => boolean;
	onToggle: () => void;
	onOpenItem: () => void;
}

function NavGroup({ group, items, open, isActive, onToggle, onOpenItem }: NavGroupProps) {
	const id = useId();
	const holdsOpenPage = !open && items.some(isActive);
	return (
		<div className="pt-1">
			<button
				type="button"
				onClick={onToggle}
				aria-expanded={open}
				aria-controls={id}
				aria-current={holdsOpenPage || undefined}
				className={cn(
					'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-[11px] uppercase tracking-wider transition-colors',
					'hover:bg-hover/70 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
					holdsOpenPage ? 'font-semibold text-fg' : 'font-medium text-fg-muted',
				)}>
				<span className="min-w-0 flex-1 truncate">{group}</span>
				{!open && <GroupDot items={items} />}
				<ChevronDown
					aria-hidden="true"
					className={cn(
						'h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none',
						!open && '-rotate-90',
					)}
				/>
			</button>
			<div id={id} role="group" aria-label={group} hidden={!open} className="space-y-0.5 pb-2">
				{items.map(item => (
					<NavItemLink key={navItemKey(item)} item={item} isActive={isActive(item)} onOpen={onOpenItem} />
				))}
			</div>
		</div>
	);
}

export function Sidebar({
	panelTitle,
	panelIcon,
	panelFavicon,
	resources,
	pages = [],
	mobileOpen,
	onMobileClose,
	collapsedGroups = [],
	storageKey = 'kratosjs_nav_groups',
}: SidebarProps) {
	const { pathname: currentPath } = useLocation();
	const leaveDrawers = useLeaveDrawers();
	const aside = useRef<HTMLElement>(null);
	const nav = useRef<HTMLElement>(null);

	const elements = useMemo(() => navigationElements(resources, pages), [resources, pages]);
	const isActive = (item: NavItem) => isNavItemActive(item, currentPath);
	const activeItem = elements.flatMap(e => (e.type === 'group' ? e.items : [e.item])).find(isActive);
	const activeKey = activeItem && navItemKey(activeItem);
	const { isOpen, toggle } = useNavigationGroups(
		storageKey,
		collapsedGroups,
		activeItem && { key: navItemKey(activeItem), group: activeItem.navigationGroup || undefined },
	);

	// On a small screen the sidebar is a drawer above the page
	useEscape(mobileOpen, onMobileClose);
	useFocusTrap(aside, mobileOpen);

	// The open page's entry into view (it may have been opened by the search)
	useEffect(() => {
		const link = nav.current?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
		const box = nav.current?.getBoundingClientRect();
		if (!link || !box || !nav.current) return;
		if (link.top < box.top) nav.current.scrollTop -= box.top - link.top + 12;
		else if (link.bottom > box.bottom) nav.current.scrollTop += link.bottom - box.bottom + 12;
	}, [activeKey]);

	const handleOpen = () => {
		leaveDrawers();
		onMobileClose();
	};

	return (
		<>
			{mobileOpen && (
				<div
					className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm lg:hidden"
					onClick={onMobileClose}
					aria-hidden="true"
				/>
			)}

			<aside
				ref={aside}
				tabIndex={-1}
				className={cn(
					'fixed inset-y-0 left-0 z-50 flex w-[248px] flex-col border-r border-border bg-surface transition-[transform,visibility] duration-300 ease-out focus:outline-none',
					'lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:shrink-0 lg:translate-x-0 lg:transition-none',
					// Closed on a small screen: `invisible` keeps the keyboard out of it too
					mobileOpen ? 'translate-x-0' : 'invisible -translate-x-full lg:visible lg:translate-x-0',
				)}>
				<div className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border px-4">
					<PanelBrandMark icon={panelIcon} favicon={panelFavicon} size="sm" className="ring-0" />
					<Slot name="sidebar.brand" as="div" className="flex items-center gap-2 empty:hidden" />
					{panelTitle && (
						<span className="min-w-0 flex-1 truncate text-sm font-semibold uppercase tracking-wide text-fg">
							{panelTitle}
						</span>
					)}
					<IconButton
						variant="ghost"
						size="sm"
						aria-label={translate('core:panel.close_menu')}
						onClick={onMobileClose}
						className="ml-auto lg:hidden">
						<X className="h-4 w-4" />
					</IconButton>
				</div>

				<nav
					ref={nav}
					className="flex-1 overflow-y-auto px-3 py-3"
					aria-label={translate('core:a11y.main_navigation')}>
					<Slot name="sidebar.top" context={{ location: currentPath }} as="div" className="mb-2 space-y-1" />
					<div className="space-y-0.5">
						{elements.map(element =>
							element.type === 'group' ? (
								<NavGroup
									key={`group-${element.group}`}
									group={element.group}
									items={element.items}
									open={isOpen(element.group)}
									isActive={isActive}
									onToggle={() => toggle(element.group)}
									onOpenItem={handleOpen}
								/>
							) : (
								<NavItemLink
									key={navItemKey(element.item)}
									item={element.item}
									isActive={isActive(element.item)}
									onOpen={handleOpen}
								/>
							),
						)}
					</div>
				</nav>

				<Slot
					name="sidebar.bottom"
					context={{ location: currentPath }}
					as="div"
					className="shrink-0 space-y-1 border-t border-border p-3"
				/>
			</aside>
		</>
	);
}

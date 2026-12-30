import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SerializedTable } from '@maxal_studio/kratosjs';
import { Icon } from '../utils/Icon';
import { cn } from '../../utils/classNames';
import { actionTextClass } from '../../utils/actionColor';
import { layerRootOf } from '../../utils/layerRoot';
import { useEscape } from '../../hooks/useEscape';
import { translate } from '../../i18n/activeLocale';
import { actionsForRecord, statesOfRow } from '../../table/actionState';

const GAP = 4;
const MARGIN = 8;
const ITEM_HEIGHT = 36;

/** Below the button when the menu fits there, else on the side with more room; never taller than that side. */
function placeAt(button: HTMLElement, itemCount: number): React.CSSProperties {
	const rect = button.getBoundingClientRect();
	const above = rect.top - GAP - MARGIN;
	const below = window.innerHeight - rect.bottom - GAP - MARGIN;
	const opensDown = below >= itemCount * ITEM_HEIGHT + 2 * MARGIN || below >= above;
	return {
		right: window.innerWidth - rect.right,
		...(opensDown ? { top: rect.bottom + GAP } : { bottom: window.innerHeight - rect.top + GAP }),
		maxHeight: opensDown ? below : above,
	};
}

interface TableActionsDropdownProps {
	schema: SerializedTable;
	rowId: any;
	/** The row: its `__actions` hide or disable conditional actions for it */
	row?: any;
	isOpen: boolean;
	onToggle: () => void;
	onAction: (actionName: string, rowId: any) => void;
}

export function TableActionsDropdown({ schema, rowId, row, isOpen, onToggle, onAction }: TableActionsDropdownProps) {
	// Actions a server-side condition hides for this row are left out, disabled ones greyed
	const actions = actionsForRecord(schema.actions, statesOfRow(row));

	const buttonRef = useRef<HTMLButtonElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const menuId = useId();
	const [place, setPlace] = useState<React.CSSProperties | null>(null);
	const isShown = isOpen && actions.length > 0;

	useLayoutEffect(() => {
		if (!isShown || !buttonRef.current) return setPlace(null);
		setPlace(placeAt(buttonRef.current, actions.length));
	}, [isShown, actions.length]);

	const items = () => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])];

	useLayoutEffect(() => {
		if (place) (items()[0] ?? menuRef.current)?.focus();
	}, [place !== null]);

	// The button has the focus again before an action opens a dialog, which returns it there
	const close = () => {
		buttonRef.current?.focus({ preventScroll: true });
		onToggle();
	};
	useEscape(isShown, close);

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.key === 'Tab') {
			event.preventDefault();
			return close();
		}
		const all = items();
		const at = all.indexOf(document.activeElement as HTMLElement);
		const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
		if (next === undefined) return;
		event.preventDefault();
		all[(next + all.length) % all.length]?.focus();
	};

	if (actions.length === 0) {
		return null;
	}

	return (
		<div className="relative inline-block">
			<button
				ref={buttonRef}
				type="button"
				onClick={onToggle}
				className={cn(
					'inline-flex h-8 w-8 items-center justify-center rounded-full bg-raised text-fg-secondary transition-colors',
					'hover:bg-hover hover:text-fg',
					'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
					isOpen && 'bg-raised text-fg shadow-soft-sm ring-1 ring-border',
				)}
				title={translate('core:common.actions')}
				aria-label={translate('core:table.row_actions')}
				aria-haspopup="menu"
				aria-controls={place ? menuId : undefined}
				aria-expanded={isOpen}>
				<Icon name="MoreVertical" size={16} />
			</button>

			{isShown &&
				place &&
				createPortal(
					<>
						<div className="fixed inset-0 z-[60]" onClick={close} aria-hidden="true" />

						<div
							ref={menuRef}
							id={menuId}
							role="menu"
							aria-label={translate('core:table.row_actions')}
							tabIndex={-1}
							onKeyDown={onKeyDown}
							className="fixed z-[61] w-48 overflow-y-auto overscroll-contain rounded-xl border border-border bg-raised py-1 shadow-soft-lg focus:outline-none"
							style={place}>
							{actions.map(action => (
								<button
									key={action.name}
									type="button"
									role="menuitem"
									tabIndex={-1}
									disabled={action.disabled}
									aria-disabled={action.disabled || undefined}
									onClick={() => {
										if (action.disabled) return;
										close();
										onAction(action.name, rowId);
									}}
									className={cn(
										'flex w-full items-center gap-2 px-4 py-2 text-left text-sm transition-colors',
										'focus-visible:outline-none focus-visible:bg-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
										action.disabled ? 'cursor-not-allowed opacity-50' : 'hover:bg-hover/70',
										actionTextClass(action.color),
									)}>
									{action.icon && <Icon name={action.icon} size={16} />}
									<span>{action.label || action.name}</span>
								</button>
							))}
						</div>
					</>,
					layerRootOf(buttonRef.current),
				)}
		</div>
	);
}

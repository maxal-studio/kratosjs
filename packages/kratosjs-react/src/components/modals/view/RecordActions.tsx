import React from 'react';
import { Edit, Trash2 } from 'lucide-react';
import { PillButton } from '../../ui/PillButton';
import { Icon } from '../../utils/Icon';
import { actionTextClass } from '../../../utils/actionColor';
import { translate } from '../../../i18n/activeLocale';
import { Slot } from '../../../slots/Slot';

export interface RecordActionsProps {
	actions: any[];
	canEdit: boolean;
	canDelete: boolean;
	onAction: (action: any) => void;
	onEdit: () => void;
	onDelete: () => void;
	/** Resource slug, forwarded to the `detail.actions` slot context. */
	resourceSlug?: string;
	/** The loaded record, forwarded to the `detail.actions` slot context. */
	record?: Record<string, any>;
}

/**
 * Sticky action bar at the top of the view modal.
 */
export function RecordActions({
	actions,
	canEdit,
	canDelete,
	onAction,
	onEdit,
	onDelete,
	resourceSlug,
	record,
}: RecordActionsProps) {
	// `empty:hidden` collapses the bar when it has no child: no button here, and nothing from a
	// slot (whose wrapper is not drawn without contributions).
	const hasButtons = actions.length > 0 || canEdit || canDelete;
	return (
		<div className="sticky top-0 z-40 flex w-full min-w-0 flex-wrap items-center gap-1.5 border-b border-border/60 bg-surface px-4 py-3 empty:hidden">
			<Slot
				name="detail.actions"
				context={{ resourceSlug, record }}
				as="div"
				className="flex flex-wrap items-center gap-1.5 empty:hidden"
			/>
			{hasButtons && (
				<div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
					{actions.map(action => (
						<PillButton
							key={action.name}
							disabled={action.disabled === true}
							onClick={() => action.disabled !== true && onAction(action)}
							textClass={actionTextClass(action.color)}
							icon={action.icon ? <Icon name={action.icon} size={16} /> : undefined}>
							{action.label}
						</PillButton>
					))}

					{canEdit && (
						<PillButton
							variant="primary"
							className="shrink-0"
							onClick={onEdit}
							icon={<Edit className="h-4 w-4" />}>
							{translate('core:common.edit')}
						</PillButton>
					)}

					{canDelete && (
						<PillButton
							variant="danger"
							className="shrink-0"
							onClick={onDelete}
							icon={<Trash2 className="h-4 w-4" />}>
							{translate('core:common.delete')}
						</PillButton>
					)}
				</div>
			)}
		</div>
	);
}

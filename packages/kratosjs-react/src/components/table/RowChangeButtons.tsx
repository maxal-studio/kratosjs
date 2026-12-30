import React from 'react';
import { Check, RotateCcw } from 'lucide-react';
import { PillButton } from '../ui/PillButton';
import { Spinner } from '../ui/Spinner';
import { translate } from '../../i18n/activeLocale';

interface RowChangeButtonsProps {
	isSaving: boolean;
	onSave: () => void;
	onReset: () => void;
}

/** Save and reset of a row's inline edits. Icons only on a phone, where they would cover the row. */
export function RowChangeButtons({ isSaving, onSave, onReset }: RowChangeButtonsProps) {
	// While saving they keep the focus but do nothing, like `Button`'s `loading`
	const busy = isSaving || undefined;
	const className = 'max-sm:w-9 max-sm:shrink-0 max-sm:px-0 aria-disabled:cursor-wait aria-disabled:opacity-60';
	return (
		<>
			<PillButton
				variant="primary"
				className={className}
				onClick={() => !isSaving && onSave()}
				aria-disabled={busy}
				aria-busy={busy}
				aria-label={translate('core:common.save')}
				title={translate('core:table.save_changes')}>
				{isSaving ? <Spinner size="sm" /> : <Check className="h-4 w-4 sm:hidden" aria-hidden />}
				<span className="max-sm:hidden">{translate('core:common.save')}</span>
			</PillButton>
			<PillButton
				className={className}
				onClick={() => !isSaving && onReset()}
				aria-disabled={busy}
				aria-label={translate('core:common.reset')}
				title={translate('core:table.reset_changes')}>
				<RotateCcw className="h-4 w-4 sm:hidden" aria-hidden />
				<span className="max-sm:hidden">{translate('core:common.reset')}</span>
			</PillButton>
		</>
	);
}

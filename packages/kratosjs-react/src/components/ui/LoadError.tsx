import React from 'react';
import { ErrorAlert } from './ErrorAlert';
import { PillButton } from './PillButton';
import { translate } from '../../i18n/activeLocale';

/** Something could not be loaded: why, and a button to try again. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
	return (
		<div className="space-y-3">
			<ErrorAlert message={message} />
			<PillButton variant="default" onClick={onRetry}>
				{translate('core:common.retry')}
			</PillButton>
		</div>
	);
}

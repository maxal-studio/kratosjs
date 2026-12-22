import { Action, type ActionCallback, type ActionHandler } from './Action';
import { SerializedAction } from '../../types';

/** A bulk action's inline handler: the same as a row action's (`data.records` are the selected rows). */
export type BulkActionHandler = ActionHandler;
export type BulkActionCallback = ActionCallback;

/**
 * BulkAction for actions on multiple selected rows
 */
export class BulkAction extends Action {
	protected _deselectRecordsAfterCompletion: boolean = true;

	/**
	 * Deselect records after completion
	 */
	deselectRecordsAfterCompletion(condition: boolean = true): this {
		this._deselectRecordsAfterCompletion = condition;
		return this;
	}

	shouldDeselectRecordsAfterCompletion(): boolean {
		return this._deselectRecordsAfterCompletion;
	}

	toJSON(): SerializedAction {
		return {
			...super.toJSON(),
			type: 'bulk-action',
			deselectAfterCompletion: this._deselectRecordsAfterCompletion,
		};
	}

	static make(name: string): BulkAction {
		return new BulkAction(name);
	}
}

import { Filter } from './Filter';
import { SerializedFilter } from '../../types';
import {
	isPerRequestOptions,
	type OptionsContext,
	type PerRequestOptions,
} from '../../../formbuilder/perRequestOptions.js';

/**
 * SelectFilter for dropdown filtering
 */
export class SelectFilter extends Filter {
	protected _options: Record<string, string> = {};
	protected _optionsFn?: PerRequestOptions;
	protected _placeholder?: string;
	protected _multiple: boolean = false;

	/**
	 * Set filter options: a record, or an `async ({ user, em }) => options` function
	 * resolved on the server per request (in the table schema endpoint).
	 * @example SelectFilter.make('lookup').options(async ({ user, em }) => myOpenLookups(em, user))
	 */
	options(options: Record<string, string> | PerRequestOptions): this {
		if (typeof options === 'function') {
			if (!isPerRequestOptions(options)) {
				throw new Error(
					`[kratosjs] SelectFilter "${this._name}": options(fn) takes an async function ({ user, em }) => options`,
				);
			}
			this._optionsFn = options;
			this._options = {};
		} else {
			this._optionsFn = undefined;
			this._options = options;
		}
		return this;
	}

	/** True when the options come from an async function resolved per request. */
	hasPerRequestOptions(): boolean {
		return this._optionsFn !== undefined;
	}

	/** The options for this request. */
	async resolveOptions(context: OptionsContext): Promise<Record<string, string>> {
		if (!this._optionsFn) return this._options;
		const value = await this._optionsFn(context);
		return value && typeof value === 'object' ? (value as Record<string, string>) : {};
	}

	/**
	 * Set placeholder text
	 */
	placeholder(placeholder: string): this {
		this._placeholder = placeholder;
		return this;
	}

	/**
	 * Allow multiple selections
	 */
	multiple(condition: boolean = true): this {
		this._multiple = condition;
		return this;
	}

	getOptions(): Record<string, string> {
		return this._options;
	}

	getPlaceholder(): string | undefined {
		return this._placeholder;
	}

	isMultiple(): boolean {
		return this._multiple;
	}

	toJSON(): SerializedFilter {
		return {
			...super.toJSON(),
			type: 'select',
			options: this._options,
			...(this._optionsFn ? { asyncOptions: true } : {}),
			placeholder: this._placeholder,
			multiple: this._multiple,
		};
	}

	static make(name: string): SelectFilter {
		return new SelectFilter(name);
	}
}

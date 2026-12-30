import { SerializedFilter } from '../../types';

/**
 * Base Filter class
 */
export class Filter {
	protected _name: string;
	protected _label?: string;
	protected _default?: any;
	protected _inUrl?: boolean;

	constructor(name: string) {
		this._name = name;
	}

	static make(name: string): Filter {
		return new Filter(name);
	}

	/**
	 * Set filter label
	 */
	label(label: string): this {
		this._label = label;
		return this;
	}

	/**
	 * Set default value
	 */
	default(value: any): this {
		this._default = value;
		return this;
	}

	/**
	 * Whether the address of the list page keeps this filter's value (`?filter.status=open`), so a
	 * reload, a link or the Back button shows the same rows. On by default for select, ternary and
	 * date filters. An address ends up in the browser's history and in server logs: turn it off for
	 * a filter by personal data. A custom filter opts in when its value is text, a list of texts or
	 * `{ from, to }`; numbers and booleans come back as text.
	 */
	inUrl(condition: boolean = true): this {
		this._inUrl = condition;
		return this;
	}

	getName(): string {
		return this._name;
	}

	getLabel(): string | undefined {
		return this._label;
	}

	getDefault(): any {
		return this._default;
	}

	toJSON(): SerializedFilter {
		return {
			type: 'filter',
			name: this._name,
			label: this._label,
			default: this._default,
			...(this._inUrl !== undefined ? { inUrl: this._inUrl } : {}),
		};
	}
}

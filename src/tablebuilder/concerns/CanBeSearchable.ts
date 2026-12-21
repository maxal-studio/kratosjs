import { Constructor, Resolvable, SearchMode, SearchableOptions } from '../types';

/**
 * Mixin that adds searchable functionality to a column
 */
export function CanBeSearchable<TBase extends Constructor>(Base: TBase): TBase & Constructor<CanBeSearchable> {
	return class extends Base {
		public _isSearchable: Resolvable<boolean> = false;
		public _searchColumns?: string[];
		public _searchMode?: SearchMode;

		searchable(condition: Resolvable<boolean> | SearchableOptions = true): this {
			if (condition !== null && typeof condition === 'object') {
				this._isSearchable = true;
				this._searchMode = condition.mode;
			} else {
				this._isSearchable = condition;
			}
			return this;
		}

		searchUsing(columns: string[]): this {
			this._isSearchable = true;
			this._searchColumns = columns;
			return this;
		}

		isSearchable(): boolean {
			if (typeof this._isSearchable === 'function') {
				return (this._isSearchable as () => boolean)();
			}
			return this._isSearchable;
		}

		getSearchColumns(): string[] | undefined {
			return this._searchColumns;
		}

		getSearchMode(): SearchMode | undefined {
			return this._searchMode;
		}
	};
}

export interface CanBeSearchable {
	/**
	 * Make the column searchable. `searchable({ mode: 'exact' })` sets how it matches:
	 * `'contains'` (default), `'prefix'` or `'exact'` (the whole search text, for identifiers).
	 */
	searchable(condition?: Resolvable<boolean> | SearchableOptions): this;
	searchUsing(columns: string[]): this;
	isSearchable(): boolean;
	getSearchColumns(): string[] | undefined;
	getSearchMode(): SearchMode | undefined;
}

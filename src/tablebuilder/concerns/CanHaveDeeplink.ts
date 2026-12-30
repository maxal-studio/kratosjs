import { Constructor } from '../types';

/**
 * Deeplink configuration for column navigation
 */
export interface DeeplinkConfig {
	resource?: string; // Resource slug (mutually exclusive with page)
	page?: string; // Page slug (mutually exclusive with resource)
	// Of a resource link: which record it opens, by exactly one of these three
	id?: ((value: any, row: Record<string, any>) => string) | string; // Function (value, row) => string, run in the browser, or a static record ID
	idField?: string; // The row's field that holds the record's ID ('gameId', or a relation: 'game'). It needs no column
	tab?: string; // The resource's list instead of a record, on this tab (a key of its tabs)
	edit?: boolean; // Open edit modal instead of view (default: false)
}

/** A column's deeplink as its JSON has it. */
export function serializeDeeplink({ id, ...rest }: DeeplinkConfig): Record<string, unknown> {
	return { ...rest, ...(typeof id === 'function' ? { idFn: id.toString() } : id ? { id } : {}) };
}

/**
 * Mixin that adds deeplink functionality to a column
 * Allows columns to navigate to resources or pages using React Router
 */
export function CanHaveDeeplink<TBase extends Constructor>(Base: TBase): TBase & Constructor<CanHaveDeeplink> {
	return class extends Base {
		public _deeplink?: DeeplinkConfig;

		/**
		 * Set deeplink configuration for this column
		 * @param config Deeplink configuration
		 */
		deeplink(config: DeeplinkConfig): this {
			// Validate config
			if (config.resource && config.page) {
				throw new Error('Deeplink cannot have both resource and page set');
			}
			if (!config.resource && !config.page) {
				throw new Error('Deeplink must have either resource or page set');
			}
			if (config.resource && [config.id, config.idField, config.tab].filter(Boolean).length !== 1) {
				throw new Error('Deeplink with resource must have exactly one of id, idField and tab set');
			}

			this._deeplink = config;
			return this;
		}

		/**
		 * Get the deeplink configuration
		 */
		getDeeplink(): DeeplinkConfig | undefined {
			return this._deeplink;
		}

		/**
		 * Check if this column has a deeplink
		 */
		hasDeeplink(): boolean {
			return !!this._deeplink;
		}
	};
}

export interface CanHaveDeeplink {
	deeplink(config: DeeplinkConfig): this;
	getDeeplink(): DeeplinkConfig | undefined;
	hasDeeplink(): boolean;
}

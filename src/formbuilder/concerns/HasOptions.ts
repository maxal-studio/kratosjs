import { Constructor, Resolvable } from '../types';
import { isPerRequestOptions, type OptionsContext, type PerRequestOptions } from '../perRequestOptions.js';

type Options = Record<string | number, string>;

/**
 * Mixin that adds options support to a component.
 *
 * `options()` takes a record, a function called when the form is built, or an `async`
 * function `({ user, em }) => options` resolved on the server per request (in the schema
 * endpoints, and before an action's or a form block's data is validated). A plain function
 * that returns a promise, or that throws when called without the request context (an
 * async function compiled to ES2016 or older), is resolved per request too; such a
 * function is called once when the form is built, so prefer `async`.
 */
export function HasOptions<TBase extends Constructor>(Base: TBase): TBase & Constructor<HasOptions> {
	return class extends Base {
		public _options?: Options | Resolvable<Options> | PerRequestOptions;
		public _optionsPerRequest = false;

		options(options: Options | Resolvable<Options> | PerRequestOptions): this {
			this._options = options;
			this._optionsPerRequest = isPerRequestOptions(options);
			return this;
		}

		getOptions(): Options {
			if (!this._options || this._optionsPerRequest) {
				return {};
			}
			let value: Options;
			try {
				value = this.evaluate(this._options as Resolvable<Options>);
			} catch (error) {
				// A function that takes the request context (`({ user, em }) => …`, e.g. an async
				// function compiled to a plain one) and cannot run without it: per request
				if (typeof this._options === 'function' && this._options.length > 0) {
					this._optionsPerRequest = true;
					return {};
				}
				throw error;
			}
			if (value && typeof (value as any).then === 'function') {
				// A function that returns a promise: resolved per request like an async one
				(value as any).then?.(undefined, () => {});
				this._optionsPerRequest = true;
				return {};
			}
			return value;
		}

		hasPerRequestOptions(): boolean {
			if (!this._optionsPerRequest && typeof this._options === 'function') this.getOptions();
			return this._optionsPerRequest;
		}

		async resolveOptions(context: OptionsContext): Promise<Options> {
			if (typeof this._options !== 'function' || !this.hasPerRequestOptions()) return this.getOptions();
			const value = await (this._options as PerRequestOptions)(context);
			return value && typeof value === 'object' ? value : {};
		}

		public evaluate<T>(value: Resolvable<T>): T {
			return typeof value === 'function' ? (value as Function)() : value;
		}
	};
}

export interface HasOptions {
	options(options: Options | Resolvable<Options> | PerRequestOptions): this;
	getOptions(): Options;
	/** True when the options come from an async function resolved per request. */
	hasPerRequestOptions(): boolean;
	/** The options for this request (`{ user, em }`). */
	resolveOptions(context: OptionsContext): Promise<Options>;
}

import { Constructor } from '../types';

/** Fraction-digit options of {@link CanFormatMoney.money}. */
export interface MoneyFormatOptions {
	/** Exact number of fraction digits (sets both minimum and maximum). */
	decimals?: number;
	/** Minimum fraction digits (default: the currency's, e.g. 2 for USD). */
	minimumFractionDigits?: number;
	/** Maximum fraction digits (default: the currency's, e.g. 2 for USD). */
	maximumFractionDigits?: number;
}

/**
 * Mixin that adds money/currency formatting functionality
 * Available only on TextColumn
 */
export function CanFormatMoney<TBase extends Constructor>(Base: TBase): TBase & Constructor<CanFormatMoney> {
	return class extends Base {
		public _moneyFormat?: string;
		public _moneyDivideBy?: number;
		public _moneyFractionDigits?: { minimum?: number; maximum?: number };

		/**
		 * Format as currency.
		 * @param currency Currency code (e.g., 'USD', 'EUR', 'GBP')
		 * @param divideBy Divide the stored value first, e.g. 100 for cents or 1_000_000 for micros
		 * @param options Fraction digits, e.g. `{ decimals: 6 }` for sub-cent amounts
		 * @example .money('USD') - formats 1234.56 as "$1,234.56"
		 * @example .money('USD', 100) - formats 123456 (cents) as "$1,234.56"
		 * @example .money('USD', 1_000_000, { maximumFractionDigits: 6 }) - formats 2475 (micros) as "$0.002475"
		 */
		money(currency: string = 'USD', divideBy?: number, options: MoneyFormatOptions = {}): this {
			if (divideBy !== undefined && (!Number.isFinite(divideBy) || divideBy === 0)) {
				throw new Error(`[kratosjs] money(): divideBy must be a non-zero number, got ${divideBy}`);
			}
			this._moneyFormat = currency;
			this._moneyDivideBy = divideBy;
			const minimum = options.decimals ?? options.minimumFractionDigits;
			const maximum = options.decimals ?? options.maximumFractionDigits;
			// Checked here (a clear error at definition) instead of an Intl RangeError on render
			for (const [name, digits] of [
				['minimum', minimum],
				['maximum', maximum],
			] as const) {
				if (digits !== undefined && (!Number.isInteger(digits) || digits < 0 || digits > 20)) {
					throw new Error(
						`[kratosjs] money(): ${name} fraction digits must be an integer from 0 to 20, got ${digits}`,
					);
				}
			}
			if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
				throw new Error(
					`[kratosjs] money(): minimum fraction digits (${minimum}) exceed the maximum (${maximum})`,
				);
			}
			this._moneyFractionDigits =
				minimum !== undefined || maximum !== undefined ? { minimum, maximum } : undefined;
			return this;
		}

		getMoneyFormat(): string | undefined {
			return this._moneyFormat;
		}

		getMoneyDivideBy(): number | undefined {
			return this._moneyDivideBy;
		}

		getMoneyFractionDigits(): { minimum?: number; maximum?: number } | undefined {
			return this._moneyFractionDigits;
		}
	};
}

export interface CanFormatMoney {
	money(currency?: string, divideBy?: number, options?: MoneyFormatOptions): this;
	getMoneyFormat(): string | undefined;
	getMoneyDivideBy(): number | undefined;
	getMoneyFractionDigits(): { minimum?: number; maximum?: number } | undefined;
}

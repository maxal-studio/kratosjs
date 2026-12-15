import { describe, expect, it } from 'vitest';
import { TextColumn } from '../src';

// KJS-23: money(currency, divideBy) dropped divideBy, so stored cents/micros showed raw.
describe('TextColumn.money', () => {
	it('serializes divideBy and fraction digits', () => {
		const json: any = TextColumn.make('cost').money('USD', 1_000_000, { maximumFractionDigits: 6 }).toJSON();
		expect(json.moneyFormat).toBe('USD');
		expect(json.moneyDivideBy).toBe(1_000_000);
		expect(json.moneyFractionDigits).toEqual({ minimum: undefined, maximum: 6 });
	});

	it('decimals sets both bounds', () => {
		const json: any = TextColumn.make('rate').money('EUR', undefined, { decimals: 4 }).toJSON();
		expect(json.moneyDivideBy).toBeUndefined();
		expect(json.moneyFractionDigits).toEqual({ minimum: 4, maximum: 4 });
	});

	it('keeps the plain form unchanged', () => {
		const json: any = TextColumn.make('price').money('USD').toJSON();
		expect(json.moneyFormat).toBe('USD');
		expect(json).not.toHaveProperty('moneyDivideBy');
		expect(json).not.toHaveProperty('moneyFractionDigits');
	});

	it('rejects a zero divisor', () => {
		expect(() => TextColumn.make('x').money('USD', 0)).toThrow(/divideBy/);
	});
});

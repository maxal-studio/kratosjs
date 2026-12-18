import { describe, expect, it } from 'vitest';
import { readableTextOn } from './accentColor';

describe('readableTextOn (accentColor text)', () => {
	it('picks the text colour with the higher contrast on a hex accent', () => {
		expect(readableTextOn('#2563eb')).toBe('#ffffff'); // 5.2:1 vs 4.0:1
		expect(readableTextOn('#60a5fa')).toBe('#0b0b0d');
		expect(readableTextOn('#facc15')).toBe('#0b0b0d');
		expect(readableTextOn('#1e3a8a')).toBe('#ffffff');
		expect(readableTextOn('#FFF')).toBe('#0b0b0d');
	});

	it('leaves a colour it cannot read to the theme', () => {
		expect(readableTextOn('rebeccapurple')).toBeNull();
		expect(readableTextOn('oklch(0.6 0.2 250)')).toBeNull();
	});
});

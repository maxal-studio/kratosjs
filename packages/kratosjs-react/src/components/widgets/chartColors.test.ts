import { expect, it } from 'vitest';
import { colorIndexes } from './ChartWidget';

it('labels share no colour while unused ones are left', () => {
	expect(colorIndexes(['draft', 'archived', 'published'], 5)).toEqual([4, 0, 1]);
	expect(new Set(colorIndexes(['a', 'published', 'active', 'b', 'c'], 5)).size).toBe(5);
	expect(colorIndexes(['a', 'b', 'c'], 2)).toEqual([0, 1, 0]);
});

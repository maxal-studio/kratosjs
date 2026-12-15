import { describe, expect, it } from 'vitest';
import { mergeHooks, type ResourceHooks } from '../src';

describe('mergeHooks', () => {
	it('composes any number of hook sets, keeping every handler in order', async () => {
		const calls: string[] = [];
		const audit: ResourceHooks = { afterCreate: async () => void calls.push('audit') };
		const own: ResourceHooks = {
			afterCreate: [async () => void calls.push('own-1'), async () => void calls.push('own-2')],
			beforeUpdate: async () => void calls.push('update'),
		};
		const metrics: ResourceHooks = { afterCreate: async () => void calls.push('metrics') };

		const merged = mergeHooks(audit, own, metrics);
		expect(Object.keys(merged).sort()).toEqual(['afterCreate', 'beforeUpdate']);
		for (const handler of merged.afterCreate as Array<() => Promise<void>>) await handler();
		expect(calls).toEqual(['audit', 'own-1', 'own-2', 'metrics']);
		expect(merged.beforeUpdate).toHaveLength(1);
	});

	it('leaves its inputs unchanged', () => {
		const a: ResourceHooks = { afterCreate: [async () => {}] };
		mergeHooks(a, { afterCreate: async () => {} });
		expect(a.afterCreate).toHaveLength(1);
	});
});

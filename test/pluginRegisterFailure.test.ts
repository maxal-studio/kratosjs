import { describe, expect, it } from 'vitest';
import { Panel, Plugin } from '../src';
import { InMemoryHttpAdapter } from '../src/http/testing';

// A plugin whose register() threw was only logged: the panel started without it (with
// the permissions plugin, without any permission checks). start() now fails.
class BrokenPlugin extends Plugin {
	getName() {
		return 'broken';
	}
	register(): void {
		throw new Error('missing config');
	}
}

describe('plugin registration failure', () => {
	it('stops start() with the plugin name and cause', async () => {
		const adapter = new InMemoryHttpAdapter();
		const panel = Panel.make('admin').httpAdapter(adapter).adminClient(false).plugins([new BrokenPlugin()]);
		await expect(panel.start(0)).rejects.toThrow(/Plugin "broken" failed to register: missing config/);
		await adapter.close().catch(() => undefined);
	});

	// 5.2.0 marked the plugins registered before running them, so a second start() skipped the
	// failed plugin and every one after it and the panel ran without them
	describe('a later call on the same panel', () => {
		function setup() {
			const calls: string[] = [];
			class Flaky extends BrokenPlugin {
				async register(): Promise<void> {
					calls.push('broken');
					await new Promise(r => setTimeout(r, 5));
					if (calls.filter(c => c === 'broken').length === 1) throw new Error('missing config');
				}
			}
			class After extends Plugin {
				getName() {
					return 'after';
				}
				register(): void {
					calls.push('after');
				}
			}
			const panel = Panel.make('admin')
				.httpAdapter(new InMemoryHttpAdapter())
				.adminClient(false)
				.jobs({ driver: { driver: 'redis' } })
				.plugins([new Flaky(), new After()]);
			return { panel, calls };
		}
		const failure = /Plugin "broken" failed to register: missing config/;

		it('start() fails again with the same error', async () => {
			const { panel, calls } = setup();
			const first = await panel.start(0).catch(e => e);
			const second = await panel.start(0).catch(e => e);
			expect(first.message).toMatch(failure);
			expect(second).toBe(first);
			expect(calls).toEqual(['broken']);
		});

		it('work() fails too', async () => {
			const { panel } = setup();
			await expect(panel.start(0)).rejects.toThrow(failure);
			await expect(panel.work({ shutdownHooks: false })).rejects.toThrow(failure);
		});

		it('a call made while plugins still register waits for them', async () => {
			const { panel, calls } = setup();
			const [a, b] = await Promise.allSettled([panel.start(0), panel.start(0)]);
			expect([a.status, b.status]).toEqual(['rejected', 'rejected']);
			expect((b as PromiseRejectedResult).reason.message).toMatch(failure);
			expect(calls).toEqual(['broken']);
		});
	});
});

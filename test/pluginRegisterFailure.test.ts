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
});

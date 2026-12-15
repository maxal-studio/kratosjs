/**
 * Smoke test after the build: the server-side entry points must load in plain Node
 * (no bundler), e.g. to render view components with renderToString in a test.
 */
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const entries = ['dist/views/index.js', 'dist/server/index.js'];
for (const entry of entries) {
	try {
		const mod = await import(pathToFileURL(path.resolve(entry)).href);
		if (Object.keys(mod).length === 0) throw new Error('no exports');
	} catch (error) {
		console.error(`[check-node-import] ${entry} does not load in Node: ${error.message}`);
		process.exit(1);
	}
}
console.log(`[check-node-import] ${entries.join(', ')} load in Node`);

import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { migrations } from '../src/migrations';

// `npm run migration:create` writes the file; src/migrations/index.ts must list it, or
// production (which only runs migrations) never creates the tables.
describe('migrations', () => {
	it('registers every migration file in src/migrations, in order', () => {
		const files = fs
			.readdirSync(path.resolve('src', 'migrations'))
			.filter(file => /^Migration.*\.ts$/.test(file))
			.map(file => file.replace(/\.ts$/, ''))
			.sort();
		expect(migrations.map(migration => migration.name)).toEqual(files);
	});
});

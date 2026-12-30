import { defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		include: ['test/**/*.test.ts'],
		setupFiles: ['./test/ownDatabase.setup.ts'],
		hookTimeout: 120_000,
		testTimeout: 30_000,
	},
});

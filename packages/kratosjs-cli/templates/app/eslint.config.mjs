import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import { defineConfig } from 'eslint/config';

export default defineConfig([
	{ ignores: ['dist', 'coverage', 'uploads', 'uploads-private'] },
	js.configs.recommended,
	tseslint.configs.recommended,
	{
		languageOptions: { globals: { ...globals.node, ...globals.browser } },
		rules: {
			// MikroORM EntitySchema definitions and resource callbacks use `any`
			'@typescript-eslint/no-explicit-any': 'off',
		},
	},
]);

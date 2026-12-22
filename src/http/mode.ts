/**
 * Whether the panel runs its Vite dev server or serves built bundles: 'production' only
 * when NODE_ENV=production, 'development' otherwise (NODE_ENV unset, as `tsx watch` leaves
 * it, `development`, `test`, ...). The admin SPA, the views and the document CSP all
 * follow this one rule, so the policy is relaxed exactly when Vite serves the pages.
 */
export function runtimeMode(env: string | undefined = process.env.NODE_ENV): 'development' | 'production' {
	return env === 'production' ? 'production' : 'development';
}

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestClient } from '../src/http/testing';
import { ALICE, startAuthPanel } from './authPanel';

/**
 * Gamnoid (5.0.0, E0): `panel.use` runs before auth, so a middleware cannot guard by session
 * state. `panel.use(mw, { after: 'auth' })` runs after the auth step, in the full request
 * context: it sees `req.auth` (and its session) on the panel API and on `panel.route` routes.
 */
let ctx: Awaited<ReturnType<typeof startAuthPanel>>;
const seen: Array<{ phase: string; path: string; user?: string; session: boolean }> = [];

beforeAll(async () => {
	ctx = await startAuthPanel({
		configure: panel => {
			panel.use(async (req, _reply, next) => {
				seen.push({
					phase: 'before',
					path: req.path,
					user: req.auth?.user?.email,
					session: !!req.auth?.session,
				});
				await next();
			});
			panel.use(
				async (req, reply, next) => {
					seen.push({
						phase: 'after',
						path: req.path,
						user: req.auth?.user?.email,
						session: !!req.auth?.session,
					});
					// A guard by session state: only a session confirmed after sign-in may pass
					if (req.path.endsWith('/guarded') && !req.auth?.session?.confirmations?.password_reconfirmed) {
						return reply.status(403).json({ message: 'Confirm first', code: 'confirm_first' });
					}
					await next();
				},
				{ after: 'auth' },
			);
			panel.route('get', '/guarded', { auth: 'required' }, (_req, reply) => reply.json({ ok: true }));
			panel.route('get', '/open', (_req, reply) => reply.json({ ok: true }));
		},
	});
});

afterAll(async () => {
	await ctx.stop();
});

describe("panel.use(mw, { after: 'auth' })", () => {
	it('sees the signed-in user and session on the panel API; plain use() still runs before auth', async () => {
		const client = createTestClient(ctx.panel);
		await client.login({ email: ALICE.email, password: ALICE.password });
		seen.length = 0;
		expect((await client.get('/meta')).status).toBe(200);
		expect(seen).toEqual([
			{ phase: 'before', path: expect.stringContaining('/meta'), user: undefined, session: false },
			{ phase: 'after', path: expect.stringContaining('/meta'), user: ALICE.email, session: true },
		]);
	});

	it('guards a panel.route route by session state', async () => {
		const client = createTestClient(ctx.panel);
		await client.login({ email: ALICE.email, password: ALICE.password });
		const refused = await client.get<{ code: string }>('/guarded', { root: true });
		expect(refused.status).toBe(403);
		expect(refused.body.code).toBe('confirm_first');
		// A route without auth: the middleware runs, with no user
		seen.length = 0;
		expect((await createTestClient(ctx.panel).get('/open', { root: true })).status).toBe(200);
		expect(seen.find(entry => entry.phase === 'after')).toMatchObject({ user: undefined });
	});

	it('does not run when auth refuses the request first', async () => {
		seen.length = 0;
		expect((await createTestClient(ctx.panel).get('/guarded', { root: true })).status).toBe(401);
		expect(seen.map(entry => entry.phase)).toEqual(['before']);
	});

	it("refuses an unknown 'after'", () => {
		expect(() => ctx.panel.use(async (_req, _reply, next) => next(), { after: 'session' as never })).toThrow(
			/after/,
		);
	});
});

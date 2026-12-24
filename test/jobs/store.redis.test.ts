/**
 * The job store contract on Redis (TEST_REDIS_URL, e.g. redis://127.0.0.1:6379/15; a Valkey
 * URL works the same). Each run uses its own key prefix and deletes its keys.
 */
import { createClient } from '@redis/client';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RedisJobStore } from '../../src/jobs/store/redis/RedisJobStore';
import { jobStoreContract, newJob } from './storeContract';

const url = process.env.TEST_REDIS_URL;

(url ? describe : describe.skip)('RedisJobStore', () => {
	jobStoreContract('redis', async () => {
		const client = createClient({ url });
		await client.connect();
		const prefix = `kratos-test:${randomBytes(4).toString('hex')}`;
		const store = new RedisJobStore(client as any, { prefix });
		const wipe = async () => {
			for await (const keys of client.scanIterator({ MATCH: `{${prefix}}*`, COUNT: 1000 })) {
				if (keys.length) await client.del(keys);
			}
		};
		return {
			store,
			reset: wipe,
			close: async () => {
				await wipe();
				await client.close();
			},
		};
	});
});

describe.runIf(process.env.TEST_REDIS_URL)('RedisJobStore prune', () => {
	it('keeps pruning past finished jobs whose unique window is still open', async () => {
		const client = createClient({ url: process.env.TEST_REDIS_URL });
		await client.connect();
		const prefix = `kratos-test:${randomBytes(4).toString('hex')}`;
		const store = new RedisJobStore(client as any, { prefix, pruneBatch: 2 });
		try {
			const T0 = 1_800_000_000_000;
			const finish = async (job: ReturnType<typeof newJob>, at: number) => {
				await store.enqueue(job, T0);
				const [c] = await store.claim('A', ['default'], 1, T0, 30_000);
				await store.complete(job.id, c.claimToken, at);
			};
			// Three kept (window open until far ahead) finish first, then two that may go
			for (let i = 0; i < 3; i++) {
				await finish(
					newJob({ uniqueKey: `w${i}`, uniqueWhile: 'window', uniqueUntil: new Date(T0 + 10 ** 9) }),
					T0 + i,
				);
			}
			const gone = [newJob(), newJob()];
			for (const [i, job] of gone.entries()) await finish(job, T0 + 10 + i);
			const policy = { completed: 1_000, cancelled: 1_000, failed: 1_000, workers: 1_000 };
			expect(await store.prune(policy as any, T0 + 1_000_000)).toBe(2);
			for (const job of gone) expect(await store.get(job.id)).toBeNull();
		} finally {
			for await (const keys of client.scanIterator({ MATCH: `{${prefix}}*`, COUNT: 1000 })) {
				if (keys.length) await client.del(keys);
			}
			await client.quit();
		}
	});
});

describe.runIf(url)('RedisJobStore, what Lua cannot roll back', () => {
	const T0 = 1_800_000_000_000;
	async function withStore(fn: (store: RedisJobStore, keys: () => Promise<string[]>) => Promise<void>) {
		const client = createClient({ url });
		await client.connect();
		const prefix = `kratos-test:${randomBytes(4).toString('hex')}`;
		const keys = () => client.keys(`{${prefix}}*`);
		try {
			await fn(new RedisJobStore(client as any, { prefix }), keys);
		} finally {
			const left = await keys();
			if (left.length) await client.del(left);
			await client.close();
		}
	}

	it('refuses a retry date that is not a number before it writes: the claim still holds', () =>
		withStore(async store => {
			const job = newJob();
			await store.enqueue(job, T0);
			const [c] = await store.claim('A', ['default'], 1, T0, 30_000);
			for (const bad of [NaN, Infinity]) {
				await expect(store.fail(job.id, c.claimToken, T0, { name: 'E', message: '' }, bad)).rejects.toThrow(
					/invalid run time/,
				);
			}
			expect(
				(await store.heartbeat('A', [{ id: job.id, token: c.claimToken }], T0, 30_000)).get(job.id)?.held,
			).toBe(true);
			expect(await store.complete(job.id, c.claimToken, T0)).toBe(true);
		}));

	it('refuses a job without a run date before it writes anything', () =>
		withStore(async (store, keys) => {
			const job = newJob({ runAt: new Date(NaN), uniqueKey: 'u', uniqueWhile: 'active' });
			await expect(store.enqueue(job, T0, { seen: true })).rejects.toThrow(/invalid run time/);
			expect(await keys()).toEqual([]);
		}));

	it('stores text with half an emoji', () =>
		withStore(async store => {
			const job = newJob({ description: 'cut \ud83d' } as any);
			await store.enqueue(job, T0);
			expect((await store.get(job.id))?.description).toBe('cut \ufffd');
		}));

	it('takes the highest priority first with more than 1000 delayed jobs due at once', () =>
		withStore(async store => {
			for (let i = 0; i < 1500; i += 100) {
				await Promise.all(
					Array.from({ length: 100 }, (_, k) =>
						store.enqueue(newJob({ runAt: new Date(T0 + i + k) }), T0 - 1),
					),
				);
			}
			const urgent = newJob({ priority: 100, runAt: new Date(T0 + 5000) });
			const mail = newJob({ queue: 'mail', runAt: new Date(T0 + 5000) });
			await store.enqueue(urgent, T0 - 1);
			await store.enqueue(mail, T0 - 1);
			expect((await store.claim('M', ['mail'], 1, T0 + 6000, 30_000)).map(j => j.id)).toEqual([mail.id]);
			expect((await store.claim('A', ['default'], 1, T0 + 6000, 30_000)).map(j => j.id)).toEqual([urgent.id]);
		}));
});

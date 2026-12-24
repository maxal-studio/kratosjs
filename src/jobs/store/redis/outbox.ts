/**
 * The Redis driver's outbox. A job dispatched inside a database transaction is written to the
 * `kratos_job_outbox` table in that transaction: a rollback drops it with the rest. This relay
 * moves committed rows to Redis and deletes them. Every process with the redis driver and a SQL
 * database runs one; they share the rows with `for update skip locked` (PostgreSQL, MySQL), and
 * a job relayed twice (a relay that stopped between Redis and its delete) is enqueued once:
 * Redis remembers relayed ids for 7 days.
 */
import type { MikroORM } from '@mikro-orm/core';
import { sqlDialect } from '../../../orm/sqlSchema.js';
import type { JobManager } from '../../JobManager.js';
import type { NewJob } from '../../types.js';
import type { RedisJobStore } from './RedisJobStore.js';

const BATCH = 100;

/** A job as the outbox keeps it (JSON), back to a NewJob. */
export function reviveOutboxJob(payload: string): NewJob {
	const job = JSON.parse(payload);
	const date = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string));
	return {
		...job,
		runAt: date(job.runAt),
		createdAt: date(job.createdAt),
		uniqueUntil: date(job.uniqueUntil),
		giveUpAt: date(job.giveUpAt),
	};
}

export function startOutboxRelay(
	manager: JobManager,
	getOrm: () => MikroORM,
): { stop(): Promise<void>; wake(): void; drain(): Promise<number> } {
	const log = manager.logger();
	let stopped = false;
	let wake: (() => void) | undefined;
	let pending = false;
	let failures = 0;

	const orm = getOrm();
	const dialect = sqlDialect(orm.em.getPlatform() as any);
	const lock = dialect === 'sqlite' ? '' : ' for update skip locked';

	// A commit anywhere in this process: rows may be waiting (savepoint commits wake it too)
	orm.em.getEventManager().registerSubscriber({
		afterTransactionCommit: () => {
			pending = true;
			wake?.();
		},
	} as any);

	/** Relay one batch; returns the rows moved. */
	async function drain(): Promise<number> {
		const store = manager.store() as RedisJobStore;
		const em: any = getOrm().em.fork();
		// A cheap look first, outside a transaction: an empty outbox costs no commit (and the
		// relay's own commits, which wake it, end here)
		const any: unknown[] = await em.execute('select id from kratos_job_outbox limit 1', [], 'all');
		if (any.length === 0) return 0;
		return em.transactional(
			async (tx: any) => {
				const rows: Array<{ id: string; payload: string }> = await tx.execute(
					`select id, payload from kratos_job_outbox order by created_at, id limit ${BATCH}${lock}`,
					[],
					'all',
				);
				if (rows.length === 0) return 0;
				for (const row of rows) {
					let job: NewJob;
					try {
						job = reviveOutboxJob(row.payload);
					} catch (error) {
						// A row that can't be read (cut short, edited by hand) is dropped, loudly: left in
						// place it would hold up every job behind it. Redis errors still roll the batch back.
						log.error(`[kratosjs] jobs: outbox row ${row.id} is not a readable job; dropping it`, {
							error: (error as Error)?.message,
						});
						continue;
					}
					const result = await store.enqueue(job, manager.now(), { seen: true });
					if (!result.duplicate) manager.onDispatch?.(job.queue);
				}
				await tx.execute(
					`delete from kratos_job_outbox where id in (${rows.map(() => '?').join(', ')})`,
					rows.map(r => r.id),
					'run',
				);
				return rows.length;
			},
			dialect === 'sqlite' ? {} : { isolationLevel: 'read committed' },
		);
	}

	const loop = (async () => {
		while (!stopped) {
			let moved = 0;
			try {
				pending = false;
				moved = await drain();
				failures = 0;
			} catch (error) {
				failures++;
				if (failures === 1 || failures % 30 === 0) {
					log.warn('[kratosjs] jobs: the outbox relay failed; retrying', {
						error: (error as Error)?.message,
					});
				}
			}
			if (stopped) break;
			if (moved === BATCH || pending) continue;
			await new Promise<void>(resolve => {
				const timer = setTimeout(done, failures ? Math.min(30_000, 1000 * 2 ** failures) : 1000);
				function done() {
					clearTimeout(timer);
					resolve();
				}
				wake = done;
			});
			wake = undefined;
		}
	})();

	return {
		wake: () => wake?.(),
		drain,
		async stop() {
			stopped = true;
			wake?.();
			await loop;
		},
	};
}

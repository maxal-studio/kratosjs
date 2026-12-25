/**
 * A worker: claims due jobs, runs them, heartbeats their leases, fires schedules, reaps jobs whose
 * worker was lost and prunes old ones. Any number of workers, in any number of processes, share
 * one store; every decision is made in the store.
 *
 * One run at a time: a try is completed, failed, released or cancelled only once its handler
 * has settled; until then its lease is renewed and its slot stays taken. A worker that couldn't
 * renew a lease in time (store unreachable, event loop blocked) aborts that run itself, before
 * another worker can take the job.
 */
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { RequestContext as OrmRequestContext } from '@mikro-orm/core';
import { childLogger } from '../http/logger.js';
import { withLocale } from '../i18n/serverT.js';
import { backoffDelay } from './backoff.js';
import { LAST_INSTANT, toMs, type Duration } from './duration.js';
import { JobTimeoutError, RetryLater, UnrecoverableError } from './errors.js';
import { newClaimToken } from './ids.js';
import { summarize, validateJobData, type JobManager } from './JobManager.js';
import type { Schedule } from './schedule.js';
import { storableText } from './text.js';
import { monotonic, withTimeout } from './timing.js';
import type { ClaimedJob, JobContext, JobRecord, JobState } from './types.js';

export interface WorkerOptions {
	/** Jobs run at once by this worker (default 5). */
	concurrency?: number;
	/** Queues this worker takes jobs from (default `['default']`). */
	queues?: string[];
	/** How long a claim holds without a heartbeat (default 60 s). Heartbeats come every third of it. */
	lease?: Duration;
	/** How often to look for due jobs when idle (default 1 s). */
	pollInterval?: Duration;
	/** On stop: how long running jobs may finish before they are aborted (default 25 s). */
	shutdownTimeout?: Duration;
	/** How long an aborted handler may take to settle before its lease is left to run out (default 30 s). */
	settleTimeout?: Duration;
	/** Fire schedules (default true). */
	schedules?: boolean;
}

type AbortReason = 'timeout' | 'cancel' | 'lease' | 'shutdown';

interface Running {
	job: ClaimedJob;
	controller: AbortController;
	reason?: AbortReason;
	/** Monotonic ms when the last confirmed renewal (or the claim) was sent. */
	renewedAt: number;
	/** Fires at renewedAt + lease − margin: the run's own deadline, whatever the loops are doing. */
	deadline?: ReturnType<typeof setTimeout>;
	/** Stop heartbeating: the handler ignored its abort and the lease is left to run out. */
	abandoned: boolean;
	/** The handler has returned; only its outcome is still being written. */
	finished: boolean;
	settled: Promise<void>;
}

const MARGIN = 5_000;
/** How often a worker looks for schedules the store lost (a Redis restart without persistence). */
const RESTORE_SCHEDULES_MS = 30_000;
/** How long one store call of a loop may take: a hung connection stops no loop. */
const CALL_MS = 60_000;
const CLAIM_MS = 30_000;
/** How long `jobs({ canRun })` may take to answer; after that the answer is no. */
const GATE_MS = 10_000;
/** A claim that got no answer may still reach the store late: undo it for this long. */
const UNDO_CLAIM_MS = 30_000;
/** Pruned this many: there may be more than one pass takes, so go on at once. */
const PRUNE_MORE = 1_000;
const MAX_RELEASES = 100;
const UNKNOWN_JOB_DELAY = 30_000;

function errorOf(error: unknown): { name: string; message: string } {
	const e = error as { name?: unknown; message?: unknown } | null;
	const name = typeof e?.name === 'string' && e.name ? e.name : 'Error';
	const message = typeof e?.message === 'string' ? e.message : String(error);
	return { name: storableText(name.slice(0, 191)), message: storableText(message.slice(0, 2000)) };
}

const sleep = (ms: number, signal?: AbortSignal) =>
	new Promise<void>(resolve => {
		const timer = setTimeout(resolve, ms);
		signal?.addEventListener('abort', () => {
			clearTimeout(timer);
			resolve();
		});
	});

/**
 * Run a job's handler with its context: its own ORM context (an entity manager of its own), the
 * locale it was dispatched in, the abort signal. Used by workers and by the sync driver.
 */
export async function runHandler(
	manager: JobManager,
	definition: any,
	data: unknown,
	job: Pick<JobRecord, 'id' | 'name' | 'queue' | 'attempts' | 'maxAttempts' | 'schedule' | 'locale'>,
	signal: AbortSignal,
	log: any,
	heartbeat: () => Promise<void>,
): Promise<void> {
	const orm = manager.host_().getOrm();
	const handle = async (em: any) => {
		const ctx: JobContext = {
			job: {
				id: job.id,
				name: job.name,
				queue: job.queue,
				attempt: job.attempts,
				maxAttempts: job.maxAttempts,
				schedule: job.schedule,
			},
			em,
			panel: manager.host_().panel,
			signal,
			log,
			heartbeat,
			retryLater: delay => {
				throw new RetryLater(delay);
			},
		};
		await definition.options.handle(data, ctx);
	};
	const inContext = () =>
		orm
			? OrmRequestContext.create(orm.em, () => handle(OrmRequestContext.getEntityManager(orm.em.name)))
			: handle(undefined);
	await (job.locale ? withLocale(job.locale, inContext) : inContext());
}

export class Worker {
	readonly id: string;
	private readonly concurrency: number;
	private readonly queues: string[];
	private readonly leaseMs: number;
	private readonly pollMs: number;
	private readonly shutdownMs: number;
	private readonly settleMs: number;
	private readonly runSchedules: boolean;
	private readonly running = new Map<string, Running>();
	private readonly stopController = new AbortController();
	/** Heartbeats outlive the other loops: running jobs keep their leases while the worker stops. */
	private readonly heartbeatController = new AbortController();
	private wake?: () => void;
	private loops: Promise<void>[] = [];
	private started = false;
	private stopping?: Promise<void>;
	private readonly startedAt: number;
	private readonly warnedSchedules = new Set<string>();
	/** Tokens of claims that got no answer → when that was, when an undo first went through (monotonic ms). */
	private readonly lostClaims = new Map<string, { at: number; undoneAt?: number }>();
	private lastUndo = 0;
	/** Due schedules of another version of the app that nobody fires → since when (monotonic ms). */
	private readonly orphans = new Map<string, { version: number; since: number }>();
	private readonly takeOverMs = 60_000;
	/** Why the gate (`jobs({ canRun })`) holds this worker, when it does. */
	private held?: string;
	private readonly log;

	constructor(
		private readonly manager: JobManager,
		options: WorkerOptions = {},
	) {
		const defaults = manager.config.worker ?? {};
		const o = { ...defaults, ...options };
		this.concurrency = o.concurrency ?? 5;
		if (!Number.isInteger(this.concurrency) || this.concurrency < 1)
			throw new Error('[kratosjs] worker concurrency must be at least 1');
		this.queues = o.queues ?? ['default'];
		this.leaseMs = toMs(o.lease ?? '60s', 'worker lease');
		if (this.leaseMs < 15_000) throw new Error('[kratosjs] worker lease must be at least 15 s');
		this.pollMs = toMs(o.pollInterval ?? '1s', 'worker pollInterval');
		this.shutdownMs = toMs(o.shutdownTimeout ?? '25s', 'worker shutdownTimeout');
		this.settleMs = toMs(o.settleTimeout ?? '30s', 'worker settleTimeout');
		this.runSchedules = o.schedules ?? true;
		this.id = `${hostname()}:${process.pid}:${randomBytes(3).toString('hex')}`;
		this.startedAt = manager.now();
		this.log = childLogger(manager.logger(), { worker: this.id });
	}

	private get store() {
		return this.manager.store();
	}

	private now(): number {
		return this.manager.now();
	}

	/** Start the loops. Resolves once the worker is registered and its schedules are synced. */
	async start(): Promise<void> {
		if (this.started) return;
		this.started = true;
		await this.touch();
		if (this.runSchedules) await this.syncSchedules();
		this.manager.onDispatch = queue => {
			if (this.queues.includes(queue)) this.wake?.();
		};
		const signal = this.stopController.signal;
		this.loops = [
			this.claimLoop(signal),
			this.every(Math.floor(this.leaseMs / 3), () => this.heartbeat(), this.heartbeatController.signal),
			this.every(5_000, () => this.ifOpen(() => withTimeout(this.reap(), CALL_MS, 'reaping')), signal, true),
			...(this.runSchedules
				? [
						this.every(
							1_000,
							() => this.ifOpen(() => withTimeout(this.fireSchedules(), CALL_MS, 'schedules')),
							signal,
						),
						this.every(
							RESTORE_SCHEDULES_MS,
							() => withTimeout(this.syncSchedules(true), CALL_MS, 'restoring schedules'),
							signal,
							true,
						),
					]
				: []),
			this.every(3_600_000, () => this.ifOpen(() => this.prune()), signal, true),
		];
		this.log.info(`Worker started (queues: ${this.queues.join(', ')}, concurrency ${this.concurrency})`);
		await this.manager.emit('worker.started', { workerId: this.id });
	}

	/** Stop: no new claims; running jobs get `shutdownTimeout` to finish, then are aborted and released. */
	stop(): Promise<void> {
		this.stopping ??= this.doStop();
		return this.stopping;
	}

	private async doStop(): Promise<void> {
		if (!this.started) return;
		this.stopController.abort();
		this.wake?.();
		const settledAll = () => Promise.all([...this.running.values()].map(r => r.settled));
		const finished = await Promise.race([settledAll().then(() => true), sleep(this.shutdownMs).then(() => false)]);
		if (!finished) {
			for (const run of this.running.values()) this.abort(run, 'shutdown');
			await Promise.race([settledAll(), sleep(Math.min(this.settleMs, 5_000))]);
		}
		// Every run has settled (or was abandoned): heartbeats may stop. Loops end once their sleeps see the abort
		this.heartbeatController.abort();
		// A loop stuck on a store call that never answers must not hold up the stop
		await Promise.race([Promise.all(this.loops), sleep(Math.min(this.settleMs, 5_000))]);
		if (this.manager.onDispatch) this.manager.onDispatch = undefined;
		await this.undoLostClaims(true);
		await withTimeout(this.store.removeWorker(this.id), 5_000, 'removing the worker').catch(() => undefined);
		this.log.info('Worker stopped');
		await this.manager.emit('worker.stopped', { workerId: this.id });
	}

	/** Jobs running now (ids). */
	runningIds(): string[] {
		return [...this.running.keys()];
	}

	// --- loops ------------------------------------------------------------------------

	private async every(ms: number, fn: () => Promise<void>, signal: AbortSignal, jitter = false): Promise<void> {
		if (jitter) await sleep(Math.floor(Math.random() * Math.min(ms, 5_000)), signal);
		while (!signal.aborted) {
			try {
				await fn();
			} catch (error) {
				this.log.warn('A worker task failed; it runs again shortly', { error: errorOf(error).message });
			}
			await sleep(ms, signal);
		}
	}

	/**
	 * Ask `jobs({ canRun })`. Only `true` opens the gate: a worker that can't tell must not run jobs
	 * that a restored database may have brought back.
	 */
	private async mayRun(): Promise<boolean> {
		const { canRun } = this.manager.config;
		if (!canRun) return true;
		const host = this.manager.host_();
		let reason: string | undefined;
		try {
			const ask = async () => canRun({ em: host.getOrm()?.em.fork(), panel: host.panel });
			if ((await withTimeout(ask(), GATE_MS, 'jobs({ canRun })')) !== true) reason = 'canRun() said no';
		} catch (error) {
			reason = `canRun() failed: ${errorOf(error).message}`;
		}
		if (reason !== this.held) {
			if (reason) this.log.warn(`Worker held, it takes no jobs and fires no schedules: ${reason}`);
			else this.log.info('Worker no longer held');
			this.held = reason;
		}
		return reason === undefined;
	}

	private async ifOpen(fn: () => Promise<void>): Promise<void> {
		if (await this.mayRun()) await fn();
	}

	private async claimLoop(signal: AbortSignal): Promise<void> {
		let failures = 0;
		while (!signal.aborted) {
			await this.undoLostClaims();
			const free = this.concurrency - this.running.size;
			let claimed = 0;
			if (free > 0 && (await this.mayRun()) && !signal.aborted) {
				try {
					const sentAt = monotonic();
					const jobs = await this.claim(free);
					failures = 0;
					claimed = jobs.length;
					// The gate may have closed between its answer and the claim (a database restored just then)
					const open = jobs.length === 0 || (await this.mayRun());
					if (signal.aborted) {
						// Stopping: these were claimed after the stop began; give them back untouched
						await Promise.all(jobs.map(job => this.giveBack(job)));
						break;
					}
					if (!open) {
						claimed = 0;
						await this.putBack(jobs[0].claimToken);
					} else for (const job of jobs) this.start_(job, sentAt);
				} catch (error) {
					failures++;
					this.log.warn('Claiming jobs failed; retrying', { error: errorOf(error).message });
				}
			}
			if (signal.aborted) break;
			// Busy and a slot left: look again at once. Otherwise wait for the poll, a dispatch or a free slot.
			if (claimed > 0 && this.running.size < this.concurrency) continue;
			await new Promise<void>(resolve => {
				const timer = setTimeout(
					done,
					failures > 0 ? Math.min(30_000, this.pollMs * 2 ** failures) : this.pollMs,
				);
				function done() {
					clearTimeout(timer);
					resolve();
				}
				this.wake = done;
				signal.addEventListener('abort', done, { once: true });
			});
			this.wake = undefined;
		}
	}

	/** Claim jobs; a claim that fails or gets no answer is remembered, and undone if it did happen. */
	private async claim(limit: number): Promise<ClaimedJob[]> {
		const token = newClaimToken();
		const call = this.store.claim(this.id, this.queues, limit, this.now(), this.leaseMs, token);
		try {
			return await withTimeout(call, CLAIM_MS, 'claiming jobs');
		} catch (error) {
			this.lostClaims.set(token, { at: monotonic() });
			// Answered after all, too late: undo it from now on
			call.then(
				() => this.lostClaims.set(token, { at: monotonic() }),
				() => undefined,
			);
			throw error;
		}
	}

	/** Undo a claim whose jobs may not start: their try and run time stay as they were. */
	private async putBack(token: string): Promise<void> {
		try {
			await withTimeout(this.store.unclaim(this.id, token, this.now()), 5_000, 'undoing a claim');
		} catch (error) {
			this.log.warn('Could not put claimed jobs back yet', { error: errorOf(error).message });
			this.lostClaims.set(token, { at: monotonic() });
		}
	}

	/**
	 * Put back the jobs of claims whose answer was lost: nobody runs them, and a try spent on them
	 * would be a run that never happened. Only between claims, so no claim in flight is undone.
	 */
	private async undoLostClaims(last = false): Promise<void> {
		if (this.lostClaims.size === 0 || (!last && monotonic() - this.lastUndo < 1_000)) return;
		this.lastUndo = monotonic();
		for (const [token, lost] of [...this.lostClaims]) {
			// Its lease has run out long ago, so the reaper took its jobs (a long outage leaves many)
			if (monotonic() - lost.at > 2 * this.leaseMs) {
				this.lostClaims.delete(token);
				continue;
			}
			try {
				const undone = await withTimeout(
					this.store.unclaim(this.id, token, this.now()),
					5_000,
					'undoing a claim',
				);
				if (undone > 0) this.log.info(`Put back ${undone} job(s) of a claim whose answer was lost`);
				lost.undoneAt ??= monotonic();
				if (monotonic() - lost.undoneAt > UNDO_CLAIM_MS) this.lostClaims.delete(token);
			} catch (error) {
				this.log.warn('Could not undo a claim yet', { error: errorOf(error).message });
				return;
			}
		}
	}

	private async touch(): Promise<void> {
		await this.store.touchWorker({
			id: this.id,
			host: hostname(),
			pid: process.pid,
			queues: this.queues,
			concurrency: this.concurrency,
			startedAt: this.startedAt,
			lastSeenAt: this.now(),
		});
	}

	private async heartbeat(): Promise<void> {
		const runs = [...this.running.values()].filter(r => !r.abandoned && r.reason !== 'lease');
		await withTimeout(this.touch(), Math.floor(this.leaseMs / 3), 'recording the worker').catch(error =>
			this.log.warn('Could not record the worker', { error: errorOf(error).message }),
		);
		if (runs.length === 0) return;
		const sentAt = monotonic();
		// A hung call must not hold up the next heartbeat; the runs' own deadlines cover the rest
		const result = await withTimeout(
			this.store.heartbeat(
				this.id,
				runs.map(r => ({ id: r.job.id, token: r.job.claimToken })),
				this.now(),
				this.leaseMs,
			),
			Math.floor(this.leaseMs / 3),
			'heartbeat',
		);
		for (const run of runs) this.renewed(run, result.get(run.job.id), sentAt);
	}

	/** Record a heartbeat's answer for a run: renewed, lost, or asked to cancel. */
	private renewed(
		run: Running,
		state: { held: boolean; cancelRequested: boolean } | undefined,
		sentAt: number,
	): void {
		if (this.running.get(run.job.id) !== run) return;
		if (!state?.held) {
			if (!run.reason && !run.finished) {
				this.log.warn(`Job ${run.job.id} (${run.job.name}): its lease was lost; aborting it`);
				this.abort(run, 'lease');
			}
			return;
		}
		if (sentAt > run.renewedAt) {
			run.renewedAt = sentAt;
			this.armDeadline(run);
		}
		if (state.cancelRequested && !run.reason) this.abort(run, 'cancel');
	}

	/** Abort the run at renewedAt + lease − margin unless a renewal comes first. */
	private armDeadline(run: Running): void {
		if (run.deadline) clearTimeout(run.deadline);
		const wait = Math.max(0, run.renewedAt + this.leaseMs - MARGIN - monotonic());
		run.deadline = setTimeout(() => {
			if (this.running.get(run.job.id) !== run || run.abandoned || run.finished || run.reason) return;
			this.log.warn(`Job ${run.job.id} (${run.job.name}): its lease could not be renewed in time; aborting it`);
			this.abort(run, 'lease');
		}, wait);
		run.deadline.unref?.();
	}

	private async reap(): Promise<void> {
		const reaped = await this.store.reap(this.now(), job => this.retryDelay(job, null));
		for (const { job, outcome } of reaped) {
			const summary = summarize(job);
			const error = { name: job.errorName ?? 'WorkerLost', message: job.errorMessage ?? '' };
			if (outcome === 'cancelled') await this.manager.emit('job.cancelled', { job: summary });
			else if (outcome === 'failed') {
				this.log.warn(`Job ${job.id} (${job.name}) failed: its worker was lost on its last try`);
				await this.manager.emit('job.failed', { job: summary, error, final: true });
			} else await this.manager.emit('job.retrying', { job: summary, error, retryAt: job.runAt });
		}
	}

	private async prune(): Promise<void> {
		const signal = this.stopController.signal;
		while (!signal.aborted) {
			const removed = await withTimeout(
				this.store.prune(this.manager.retentionPolicy(), this.now()),
				CALL_MS,
				'pruning',
			);
			if (removed > 0) this.log.debug(`Pruned ${removed} finished job(s)`);
			if (removed < PRUNE_MORE) return;
			await sleep(1_000, signal);
		}
	}

	// --- schedules --------------------------------------------------------------------

	/**
	 * Write the code's schedules to the store. `onlyMissing`: just those the store doesn't have,
	 * because a running worker must not take a schedule back from a newer version of the app.
	 */
	private async syncSchedules(onlyMissing = false, only?: Schedule): Promise<void> {
		const now = this.now();
		let schedules = only ? [only] : this.manager.schedules();
		if (onlyMissing) {
			if (schedules.length === 0) return;
			const stored = new Set((await this.store.listSchedules()).map(s => s.name));
			schedules = schedules.filter(s => !stored.has(s.name));
			if (schedules.length) {
				this.log.warn(
					`Schedules missing from the store, writing them again: ${schedules.map(s => s.name).join(', ')}`,
				);
			}
		}
		const items = schedules.map(s => {
			const next = s.nextAfter(now - 1, now) ?? Number.MAX_SAFE_INTEGER;
			return {
				name: s.name,
				job: s.job.name,
				spec: s.spec(),
				nextRunAt: s.cronSpec ? next : now + s.intervalMs!,
			};
		});
		if (items.length) await this.store.syncSchedules(items, now, { onlyMissing });
	}

	private async fireSchedules(): Promise<void> {
		const now = this.now();
		const due = await this.store.dueSchedules(now);
		if (due.length === 0) return;
		const mine = new Map(this.manager.schedules().map(s => [s.name, s]));
		for (const stored of due) {
			const s = mine.get(stored.name);
			if (!s) continue; // removed from the code: never fires
			if (stored.spec !== s.spec()) {
				if (!this.warnedSchedules.has(s.name)) {
					this.warnedSchedules.add(s.name);
					this.log.warn(
						`Schedule "${s.name}" is stored as ${stored.spec} but this worker's code says ${s.spec()}; ` +
							'another version of the app owns it, so this worker leaves it alone',
					);
				}
				await this.adoptOrphan(s, stored.version);
				continue;
			}
			try {
				await this.fireOne(s, stored.nextRunAt, stored.version, now);
			} catch (error) {
				// One schedule's trouble holds up no other
				this.log.error(`Schedule "${s.name}" could not fire`, { error: errorOf(error).message });
			}
		}
	}

	/**
	 * A due schedule of another version of the app: its workers fire it within a second or two. When
	 * nobody has for a minute, that version is gone (an old worker wrote its schedule back after
	 * Redis lost it, then stopped): this version takes the schedule over.
	 */
	private async adoptOrphan(s: Schedule, version: number): Promise<void> {
		const seen = this.orphans.get(s.name);
		if (seen?.version !== version) {
			this.orphans.set(s.name, { version, since: monotonic() });
		} else if (monotonic() - seen.since >= this.takeOverMs) {
			this.orphans.delete(s.name);
			this.log.warn(`Schedule "${s.name}": no worker of the version that owns it is left; taking it over`);
			await this.syncSchedules(false, s);
		}
	}

	private async fireOne(s: Schedule, expected: number, version: number, now: number): Promise<void> {
		const next = s.cronSpec ? (s.nextAfter(now) ?? Number.MAX_SAFE_INTEGER) : s.nextAfter(now, expected)!;
		const late = now - expected;
		let run = true;
		if ((s.options.missed ?? 'once') === 'skip' && late > 60_000) run = false;
		if (run && !s.options.overlap && (await this.store.scheduleActive(s.name))) run = false;
		let job = null;
		if (run) {
			try {
				job = await this.manager.build(
					s.job,
					s.data,
					{ queue: s.options.queue, priority: s.options.priority },
					s.name,
				);
			} catch (error) {
				// Its data fails the job's schema (or the like): skip this tick, keep the schedule moving
				this.log.error(`Schedule "${s.name}": its job could not be built; skipping this run`, {
					error: errorOf(error).message,
				});
			}
		}
		const result = await this.store.fireSchedule(s.name, version, s.spec(), next, job, now);
		if (result.fired && result.jobId && job) this.manager.onDispatch?.(job.queue);
	}

	// --- running a job ----------------------------------------------------------------

	private retryDelay(job: JobRecord, error: unknown): number {
		const definition = this.manager.definition(job.name);
		try {
			return backoffDelay(definition?.options.backoff, job.attempts, error);
		} catch (thrown) {
			// The app's backoff function threw (it gets no error for a lost worker): the job, and the
			// lost jobs behind it, must still move
			this.log.error(`The backoff of job "${job.name}" threw; using the default delay`, {
				error: errorOf(thrown).message,
			});
			return backoffDelay(undefined, job.attempts, error);
		}
	}

	private abort(run: Running, reason: AbortReason): void {
		if (run.reason || run.finished) return;
		run.reason = reason;
		run.controller.abort(new Error(`Job aborted: ${reason}`));
		// A handler that ignores its signal is left to its lease: stop renewing it after settleMs
		const timer = setTimeout(() => {
			if (this.running.get(run.job.id) === run && !run.finished) {
				run.abandoned = true;
				this.log.error(
					`Job ${run.job.id} (${run.job.name}) did not stop ${this.settleMs} ms after it was aborted (${reason}); ` +
						'its lease is left to run out and its slot stays taken until it returns',
				);
			}
		}, this.settleMs);
		timer.unref?.();
	}

	private start_(job: ClaimedJob, claimSentAt: number): void {
		const run: Running = {
			job,
			controller: new AbortController(),
			renewedAt: claimSentAt,
			abandoned: false,
			finished: false,
			settled: Promise.resolve(),
		};
		this.running.set(job.id, run);
		this.armDeadline(run);
		run.settled = this.execute(run)
			.catch(error =>
				this.log.error(`Job ${job.id} (${job.name}) could not run`, { error: errorOf(error).message }),
			)
			.finally(() => {
				if (run.deadline) clearTimeout(run.deadline);
				this.running.delete(job.id);
				this.wake?.();
			});
	}

	/** Put a claimed job back without spending its try (claimed while stopping). */
	private async giveBack(job: ClaimedJob): Promise<void> {
		await this.store
			.release(job.id, job.claimToken, this.now(), this.now(), true, false)
			.catch(error => this.log.warn(`Could not give job ${job.id} back`, { error: errorOf(error).message }));
	}

	private async execute(run: Running): Promise<void> {
		const { job } = run;
		const definition = this.manager.definition(job.name);
		const log = childLogger(this.log, { job: job.id, jobName: job.name, attempt: job.attempts });
		if (!definition) {
			// A job this worker's code doesn't know (a newer version dispatched it): give it back
			log.warn(`No job named "${job.name}" in this worker; putting it back for another worker`);
			const release =
				job.releases + 1 >= MAX_RELEASES
					? this.store.fail(
							job.id,
							job.claimToken,
							this.now(),
							{ name: 'UnknownJob', message: `No worker knows the job "${job.name}"` },
							null,
						)
					: this.store.release(
							job.id,
							job.claimToken,
							this.now(),
							this.now() + UNKNOWN_JOB_DELAY,
							true,
							true,
						);
			await release.catch(error => log.error('Could not put the job back', { error: errorOf(error).message }));
			return;
		}
		const startedMono = monotonic();
		await this.manager.emit('job.started', { job: summarize(job), workerId: this.id });
		const timeoutMs = definition.options.timeout ? toMs(definition.options.timeout, 'job timeout') : undefined;
		const timer = timeoutMs ? setTimeout(() => this.abort(run, 'timeout'), timeoutMs) : undefined;
		let error: unknown;
		let ok = false;
		try {
			const data = await validateJobData(definition, job.data);
			await this.invoke(definition, data, run, log);
			ok = true;
		} catch (e) {
			error = e;
		} finally {
			if (timer) clearTimeout(timer);
		}
		// The handler has settled: only now may the job change hands
		run.finished = true;
		await this.settle(run, ok, error, timeoutMs, startedMono, log).catch(e =>
			log.error('Could not record the outcome of a job; its lease will run out and it is retried', {
				error: errorOf(e).message,
			}),
		);
	}

	private async invoke(definition: any, data: unknown, run: Running, log: any): Promise<void> {
		const { job } = run;
		await runHandler(this.manager, definition, data, job, run.controller.signal, log, async () => {
			const sentAt = monotonic();
			const result = await this.store.heartbeat(
				this.id,
				[{ id: job.id, token: job.claimToken }],
				this.now(),
				this.leaseMs,
			);
			const state = result.get(job.id);
			this.renewed(run, state, sentAt);
			if (!state?.held) throw new Error('The lease of this job was lost');
		});
	}

	/**
	 * Write a run's outcome. A write that fails (the connection dropped) is tried again while the
	 * lease holds, or a job that finished would run again. The claim token fences every try. Not
	 * held after a failed try: that try may have been recorded and only its answer lost.
	 */
	private async record(run: Running, state: JobState, write: () => Promise<boolean>, log: any): Promise<boolean> {
		const lease = this.leaseMs - MARGIN;
		const giveUpAt = monotonic() + lease;
		for (let tries = 0; ; tries++) {
			try {
				const held = await withTimeout(write(), Math.floor(this.leaseMs / 3), 'recording the outcome');
				if (held || tries === 0) return held;
				const stored = await withTimeout(this.store.get(run.job.id), 5_000, 'reading the job');
				return stored?.workerId === this.id && stored.state === state && stored.attempts === run.job.attempts;
			} catch (error) {
				const left = Math.min(giveUpAt, run.renewedAt + lease) - monotonic();
				if (left <= 0) throw error;
				if (tries === 0) {
					log.warn('Could not record the outcome of a job; trying again while its lease holds', {
						error: errorOf(error).message,
					});
				}
				await sleep(Math.min(left, 250 * 2 ** Math.min(tries, 4)));
			}
		}
	}

	private async settle(
		run: Running,
		ok: boolean,
		error: unknown,
		timeoutMs: number | undefined,
		startedMono: number,
		log: any,
	): Promise<void> {
		const { job } = run;
		const store = this.store;
		const now = this.now();
		const summary = () => summarize(job);
		if (run.reason === 'lease' || run.abandoned) {
			// Another worker may hold it now: write nothing (the reaper or its new worker decides)
			return;
		}
		// Finished, even after a cancel, shutdown or timeout asked it to stop: it is done
		if (ok) {
			if (await this.record(run, 'completed', () => store.complete(job.id, job.claimToken, now), log)) {
				await this.manager.emit('job.completed', {
					job: { ...summary(), state: 'completed' },
					workerId: this.id,
					durationMs: monotonic() - startedMono,
				});
			}
			return;
		}
		if (run.reason === 'cancel') {
			const cancelled = () => store.finishCancelled(job.id, job.claimToken, now);
			if (await this.record(run, 'cancelled', cancelled, log)) {
				log.info('Job cancelled');
				await this.manager.emit('job.cancelled', { job: { ...summary(), state: 'cancelled' } });
			}
			return;
		}
		if (run.reason === 'shutdown') {
			// Not the job's fault: give the try back
			await this.record(run, 'queued', () => store.release(job.id, job.claimToken, now, now, true, true), log);
			return;
		}
		if (run.reason === 'timeout') error = new JobTimeoutError(timeoutMs!);
		if (error instanceof RetryLater) {
			const giveUp = job.giveUpAt && job.giveUpAt.getTime() <= now + error.delayMs;
			if (job.releases + 1 < MAX_RELEASES && !giveUp) {
				const at = Math.min(LAST_INSTANT, now + error.delayMs);
				await this.record(run, 'queued', () => store.release(job.id, job.claimToken, now, at, true, true), log);
				return;
			}
			error = new Error(
				giveUp ? 'retryLater() past the job’s giveUpAfter' : `retryLater() ${MAX_RELEASES} times`,
			);
		}
		const e = errorOf(error);
		const final =
			error instanceof UnrecoverableError ||
			(error as Error)?.name === 'JobDataError' ||
			job.attempts >= job.maxAttempts ||
			(job.giveUpAt !== null && job.giveUpAt.getTime() <= now);
		const retryAt = final ? null : now + this.retryDelay(job, error);
		const fail = () => store.fail(job.id, job.claimToken, now, this.manager.storedError(e), retryAt);
		if (!(await this.record(run, final ? 'failed' : 'queued', fail, log))) return;
		if (final) {
			log.warn(`Job failed: ${e.name}`, { attempts: job.attempts });
			await this.manager.emit('job.failed', {
				job: { ...summary(), state: 'failed', errorName: e.name, errorMessage: e.message },
				error: e,
				final: true,
			});
		} else {
			log.info(`Job failed (${e.name}); retrying`, { attempts: job.attempts });
			await this.manager.emit('job.failed', {
				job: { ...summary(), errorName: e.name, errorMessage: e.message },
				error: e,
				final: false,
			});
			await this.manager.emit('job.retrying', { job: summary(), error: e, retryAt: new Date(retryAt!) });
		}
	}
}

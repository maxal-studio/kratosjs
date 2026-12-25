import { childLogger } from '../http/logger.js';
import { createHash } from 'node:crypto';
import type { MikroORM } from '@mikro-orm/core';
import { TransactionContext } from '@mikro-orm/core';
import type { KratosLogger } from '../http/logger.js';
import { issuePath } from '../http/standardSchema.js';
import { scopedLocale } from '../i18n/serverT.js';
import type { FreshAuthOptions } from '../auth/freshAuth.js';
import { storeClock, type JobClock } from './clock.js';
import type { JobDefinition, JobDispatcher } from './defineJob.js';
import { LAST_INSTANT, toMs, type Duration } from './duration.js';
import { storableText } from './text.js';
import { JobDataError } from './errors.js';
import { newJobId } from './ids.js';
import type { Schedule } from './schedule.js';
import type { JobListFilter, JobListPage, JobStore, StoredSchedule, WorkerInfo } from './store/JobStore.js';
import type { DispatchOptions, DispatchResult, JobRecord, JobState, NewJob, UniqueOptions } from './types.js';
import type { WorkerOptions } from './Worker.js';

/** The Redis driver's connection. The client package (`@redis/client`) is loaded only for it. */
export interface RedisDriverConfig {
	driver: 'redis';
	/** `redis://…` / `rediss://…` (default `process.env.REDIS_URL`, then `redis://127.0.0.1:6379`). */
	url?: string;
	/** Extra options for `createClient` of `@redis/client`. */
	options?: Record<string, unknown>;
	/** Key prefix; all keys share one hash tag, so they sit on one node (default `kratos:jobs`). Redis Cluster is not supported. */
	prefix?: string;
}

export type JobsDriver = 'database' | 'sync' | { driver: 'database' } | { driver: 'sync' } | RedisDriverConfig;

export interface JobsAdminOptions {
	/**
	 * Who may open the jobs pages. Without it, only a declared permissions provider decides
	 * (`panel.permissionsProvider()`); with neither, nobody sees them.
	 */
	access?: (user: any) => boolean | Promise<boolean>;
	/** Show error messages on the pages (default false: they can hold personal data). */
	errorMessages?: boolean;
	/**
	 * The pages' actions (retry, cancel, pause, resume, run now) need a recent sign-in or
	 * confirmation, like `Action.requireFreshAuth()`: `true` for the panel's defaults, or options.
	 */
	freshAuth?: boolean | FreshAuthOptions;
	/** Navigation group of the pages (default `'System'`). */
	navigationGroup?: string;
}

export interface JobsConfig {
	/** `'database'` (default): the app's database. `{ driver: 'redis', url }`: Redis. `'sync'`: run at dispatch (tests, scripts). */
	driver?: JobsDriver;
	jobs?: JobDefinition<any, any>[];
	schedules?: Schedule[];
	/** Also run a worker inside `start()` (small apps). Production apps run `panel.work()` in its own process. */
	runInProcess?: boolean | WorkerOptions;
	/** Defaults for `panel.work()`. */
	worker?: WorkerOptions;
	/**
	 * A gate every worker asks before it takes jobs, and again before it starts those it took.
	 * Unless it answers `true` (an error, or no answer in 10 s, counts as no) the worker holds: it
	 * claims nothing, fires no schedule and leaves the store's jobs as they are, until the gate opens.
	 * Jobs running already go on. Read the answer from where every worker sees it (the database, Redis),
	 * for example a "restore pending" mark. Asked about once a second or more, so keep it cheap.
	 * The sync driver doesn't ask.
	 */
	canRun?: (ctx: JobsGateContext) => boolean | Promise<boolean>;
	/** How long finished jobs stay (defaults: completed 24 h, cancelled 7 d, failed 30 d). */
	retention?: { completed?: Duration; cancelled?: Duration; failed?: Duration };
	/** The admin pages (Jobs, Schedules, Workers). `false`: none. */
	admin?: false | JobsAdminOptions;
	/** Default tries of a job (default 5). */
	attempts?: number;
	/**
	 * Keep a failed try's error message in the store (default true). `false` keeps the error's
	 * name only, for apps whose error messages may carry personal data.
	 */
	storeErrorMessages?: boolean;
}

/** What `jobs({ canRun })` gets. */
export interface JobsGateContext {
	/** A fresh EntityManager (undefined in an app without a database). */
	em: any;
	/** The panel. */
	panel: any;
}

/** Events, each with the job (never its data). */
export interface JobEventMap {
	'job.started': { job: JobSummary; workerId: string };
	'job.completed': { job: JobSummary; workerId: string; durationMs: number };
	'job.retrying': { job: JobSummary; error: { name: string; message: string }; retryAt: Date };
	'job.failed': { job: JobSummary; error: { name: string; message: string }; final: boolean };
	'job.cancelled': { job: JobSummary };
	'worker.started': { workerId: string };
	'worker.stopped': { workerId: string };
}

/** A job without its data, as events and the admin pages see it. */
export type JobSummary = Omit<JobRecord, 'data'> & { description: string | null };

const MAX_DATA_BYTES = 512 * 1024;
const QUEUE = /^[A-Za-z0-9_.:-]{1,64}$/;
const DAY = 86_400_000;

export function summarize(job: JobRecord & { description?: string | null }): JobSummary {
	const { data: _data, ...rest } = job;
	return { ...rest, description: job.description ?? null };
}

/** The stored form of a unique key: per job, exact on every collation, any length. */
export function uniqueKeyHash(jobName: string, key: string): string {
	return createHash('sha256').update(`${jobName}\u0000${key}`).digest('hex');
}

function jsonCopy(data: unknown, jobName: string): unknown {
	let text: string | undefined;
	try {
		text = JSON.stringify(data ?? null);
	} catch (error) {
		throw new JobDataError(`Job "${jobName}": its data is not JSON (${(error as Error).message})`);
	}
	if (Buffer.byteLength(text) > MAX_DATA_BYTES) {
		throw new JobDataError(
			`Job "${jobName}": its data is larger than 512 KB. Store the payload in your database and pass its id.`,
		);
	}
	return JSON.parse(text);
}

/** Validate job data with the job's schema; throws {@link JobDataError} with the issues. @internal */
export async function validateJobData(job: JobDefinition<any, any>, data: unknown): Promise<unknown> {
	const schema = job.options.schema;
	if (!schema) return data;
	const result = await schema['~standard'].validate(data);
	if (result.issues) {
		const issues = result.issues.map(issue => ({ path: issuePath(issue), message: issue.message }));
		throw new JobDataError(
			`Job "${job.name}": invalid data (${issues.map(i => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ')})`,
			issues,
		);
	}
	return result.value;
}

type Listener<K extends keyof JobEventMap> = (event: JobEventMap[K]) => void | Promise<void>;

/** A record of dispatches for tests: `panel.jobs().fake()`. */
export interface JobsFake {
	dispatched(job?: JobDefinition<any, any>): Array<{ name: string; data: unknown; options: DispatchOptions }>;
	assertDispatched(job: JobDefinition<any, any>, match?: (data: any) => boolean): void;
	assertNotDispatched(job: JobDefinition<any, any>): void;
	assertNothingDispatched(): void;
	/** Dispatch for real again. */
	restore(): void;
}

export interface JobManagerHost {
	getOrm(): MikroORM | undefined;
	getLogger(): KratosLogger;
	/** The panel, for handlers' `ctx.panel`. */
	panel: unknown;
}

/**
 * The jobs of one panel: `panel.jobs()`. Holds the definitions, the store and the clock, and
 * dispatches; workers (`panel.work()`) run what it stores.
 */
export class JobManager implements JobDispatcher {
	readonly config: JobsConfig;
	private readonly definitions = new Map<string, JobDefinition<any, any>>();
	private readonly scheduleList: Schedule[] = [];
	private readonly listeners = new Map<keyof JobEventMap, Set<Listener<any>>>();
	private storeInstance?: JobStore;
	private clockInstance?: JobClock;
	private fakeRecord?: Array<{ name: string; data: unknown; options: DispatchOptions }>;
	private booted = false;
	/** Wakes this process's worker when it dispatches (no wait for the next poll). @internal */
	onDispatch?: (queue: string) => void;
	/** The redis driver's outbox relay, woken after a commit. @internal */
	onCommit?: () => void;

	constructor(
		private readonly host: JobManagerHost,
		config: JobsConfig,
	) {
		this.config = { ...config };
		this.driverName(); // validate early
		if (config.attempts !== undefined && (!Number.isInteger(config.attempts) || config.attempts < 1)) {
			throw new Error('[kratosjs] jobs({ attempts }) must be a whole number of at least 1');
		}
		if (config.canRun !== undefined && typeof config.canRun !== 'function') {
			throw new Error('[kratosjs] jobs({ canRun }) must be a function');
		}
		this.add({ jobs: config.jobs, schedules: config.schedules });
	}

	/** `'database' | 'redis' | 'sync'`. */
	driverName(): 'database' | 'redis' | 'sync' {
		const driver = this.config.driver ?? 'database';
		const name = typeof driver === 'string' ? driver : driver?.driver;
		if (name !== 'database' && name !== 'redis' && name !== 'sync') {
			throw new Error(
				`[kratosjs] jobs({ driver }): unknown driver ${JSON.stringify(name)} (use 'database', 'sync' or { driver: 'redis' })`,
			);
		}
		return name;
	}

	/** The Redis config, when the driver is Redis. @internal */
	redisConfig(): RedisDriverConfig | undefined {
		const driver = this.config.driver;
		return typeof driver === 'object' && driver.driver === 'redis' ? driver : undefined;
	}

	/** Add jobs and schedules (plugins call this from `register()`). */
	add(items: { jobs?: JobDefinition<any, any>[]; schedules?: Schedule[] }): this {
		if (this.booted) throw new Error('[kratosjs] jobs().add(): add jobs before the panel starts');
		for (const job of items.jobs ?? []) {
			const existing = this.definitions.get(job.name);
			if (existing && existing !== job) throw new Error(`[kratosjs] Two jobs are named "${job.name}"`);
			job._bind(this, this);
			this.definitions.set(job.name, job);
		}
		for (const s of items.schedules ?? []) {
			if (this.scheduleList.some(other => other.name === s.name)) {
				throw new Error(`[kratosjs] Two schedules are named "${s.name}"`);
			}
			s.spec(); // has .cron() or .every()
			this.scheduleList.push(s);
			if (!this.definitions.has(s.job.name)) this.add({ jobs: [s.job] });
		}
		return this;
	}

	definition(name: string): JobDefinition<any, any> | undefined {
		return this.definitions.get(name);
	}

	definitionNames(): string[] {
		return [...this.definitions.keys()];
	}

	schedules(): readonly Schedule[] {
		return this.scheduleList;
	}

	/** @internal Called by the panel once its ORM (if any) is up. */
	async boot(store: JobStore): Promise<void> {
		this.storeInstance = store;
		this.clockInstance = storeClock(() => store.now());
		await this.clockInstance.sync();
		this.booted = true;
	}

	isBooted(): boolean {
		return this.booted;
	}

	/** @internal */
	store(): JobStore {
		if (!this.storeInstance) {
			throw new Error(
				'[kratosjs] Jobs are not ready: dispatch after panel.start() or panel.work() has booted the panel.',
			);
		}
		return this.storeInstance;
	}

	/** Milliseconds on the store's clock. @internal */
	now(): number {
		return this.clockInstance?.now() ?? Date.now();
	}

	/** @internal tests */
	setClock(clock: JobClock): void {
		this.clockInstance = clock;
	}

	logger(): KratosLogger {
		return this.host.getLogger();
	}

	host_(): JobManagerHost {
		return this.host;
	}

	/** A failed try's error as the store keeps it. */
	storedError(error: { name: string; message: string }): { name: string; message: string } {
		return this.config.storeErrorMessages === false ? { name: error.name, message: '' } : error;
	}

	retentionPolicy() {
		const r = this.config.retention ?? {};
		return {
			completed: toMs(r.completed ?? '24h', 'retention.completed'),
			cancelled: toMs(r.cancelled ?? '7d', 'retention.cancelled'),
			failed: toMs(r.failed ?? '30d', 'retention.failed'),
			workers: DAY,
		};
	}

	// --- events -----------------------------------------------------------------------

	on<K extends keyof JobEventMap>(event: K, listener: Listener<K>): () => void {
		let set = this.listeners.get(event);
		if (!set) this.listeners.set(event, (set = new Set()));
		set.add(listener);
		return () => set!.delete(listener);
	}

	/** @internal */
	async emit<K extends keyof JobEventMap>(event: K, payload: JobEventMap[K]): Promise<void> {
		for (const listener of this.listeners.get(event) ?? []) {
			try {
				await listener(payload);
			} catch (error) {
				this.logger().error(`A listener of ${event} threw`, { error: (error as Error)?.message });
			}
		}
	}

	// --- dispatch ---------------------------------------------------------------------

	/** Build the stored job of a dispatch. @internal */
	async build(
		job: JobDefinition<any, any>,
		data: unknown,
		options: DispatchOptions = {},
		schedule: string | null = null,
	): Promise<NewJob> {
		const definition = this.definitions.get(job.name);
		if (definition !== job) {
			throw new Error(`[kratosjs] Job "${job.name}" is not listed in this panel's jobs({ jobs: [...] })`);
		}
		const copy = jsonCopy(data, job.name);
		const valid = await validateJobData(job, copy);
		const now = this.now();
		let runAt = now;
		if (options.at !== undefined) runAt = options.at.getTime();
		else if (options.delay !== undefined) runAt = now + toMs(options.delay, `dispatch(${job.name}) delay`);
		if (!Number.isFinite(runAt) || runAt > LAST_INSTANT)
			throw new Error(`[kratosjs] dispatch(${job.name}): invalid run time (it must be before the year 2100)`);
		runAt = Math.max(0, runAt);
		const queue = options.queue ?? job.options.queue ?? 'default';
		if (!QUEUE.test(queue))
			throw new Error(
				`[kratosjs] dispatch(${job.name}): queue ${JSON.stringify(queue)} must be 1-64 letters, digits or _ . : -`,
			);
		const priority = options.priority ?? job.options.priority ?? 0;
		if (!Number.isInteger(priority) || priority < -100 || priority > 100) {
			throw new Error(`[kratosjs] dispatch(${job.name}): priority must be a whole number from -100 to 100`);
		}
		const maxAttempts = options.attempts ?? job.options.attempts ?? this.config.attempts ?? 5;
		if (!Number.isInteger(maxAttempts) || maxAttempts < 1)
			throw new Error(`[kratosjs] dispatch(${job.name}): attempts must be at least 1`);
		const unique: string | UniqueOptions | undefined = options.unique ?? job.options.unique?.(valid);
		let uniqueKey: string | null = null;
		let uniqueUntil: Date | null = null;
		let uniqueWhile: NewJob['uniqueWhile'] = null;
		if (unique !== undefined) {
			const spec = typeof unique === 'string' ? { key: unique } : unique;
			if (typeof spec.key !== 'string' || spec.key === '')
				throw new Error(`[kratosjs] dispatch(${job.name}): unique key must be a non-empty string`);
			uniqueKey = uniqueKeyHash(job.name, spec.key);
			if (spec.for !== undefined) {
				uniqueWhile = 'window';
				uniqueUntil = new Date(Math.min(LAST_INSTANT, now + toMs(spec.for, 'unique.for')));
			} else uniqueWhile = spec.while ?? 'active';
		}
		let description: string | null = null;
		if (job.options.describe) {
			try {
				description = storableText(String(job.options.describe(valid)).slice(0, 255));
			} catch {
				description = null;
			}
		}
		const record: NewJob & { description: string | null } = {
			id: newJobId(now),
			name: job.name,
			queue,
			data: copy,
			priority,
			maxAttempts,
			runAt: new Date(runAt),
			createdAt: new Date(now),
			uniqueKey,
			uniqueUntil,
			uniqueWhile,
			locale: options.locale ?? scopedLocale() ?? null,
			schedule,
			giveUpAt: job.options.giveUpAfter
				? new Date(Math.min(LAST_INSTANT, now + toMs(job.options.giveUpAfter, 'giveUpAfter')))
				: null,
			description,
		};
		return record;
	}

	/** The EntityManager of the caller's transaction, when there is one. */
	private transactionEm(options: DispatchOptions): any {
		if (options.em) return options.em;
		const orm = this.host.getOrm();
		if (!orm) return undefined;
		const em: any = TransactionContext.getEntityManager(orm.em.name);
		return em?.isInTransaction?.() ? em : undefined;
	}

	async dispatch(
		job: JobDefinition<any, any>,
		data: unknown,
		options: DispatchOptions = {},
	): Promise<DispatchResult> {
		if (this.fakeRecord) {
			if (this.definitions.get(job.name) !== job)
				throw new Error(`[kratosjs] Job "${job.name}" is not listed in this panel's jobs`);
			await validateJobData(job, jsonCopy(data, job.name));
			this.fakeRecord.push({ name: job.name, data: jsonCopy(data, job.name), options });
			return { id: newJobId(), duplicate: false };
		}
		const record = await this.build(job, data, options);
		if (this.driverName() === 'sync') return this.runSync(job, record);
		const store = this.store();
		const em = this.transactionEm(options);
		if (this.driverName() === 'redis' && em) {
			return this.toOutbox(em, record);
		}
		const result = await store.enqueue(record, this.now(), this.driverName() === 'database' && em ? { em } : {});
		if (!result.duplicate) this.onDispatch?.(record.queue);
		return result;
	}

	/**
	 * The sync driver: the job runs now, in the caller, once. Delay, unique, retries and the
	 * caller's transaction are ignored; an error reaches the caller. For development and tests.
	 */
	private async runSync(job: JobDefinition<any, any>, record: NewJob): Promise<DispatchResult> {
		const { runHandler } = await import('./Worker.js');
		const data = await validateJobData(job, record.data);
		const log = childLogger(this.logger(), { job: record.id, jobName: record.name });
		const controller = new AbortController();
		const timeoutMs = job.options.timeout ? toMs(job.options.timeout, 'job timeout') : undefined;
		const timer = timeoutMs ? setTimeout(() => controller.abort(new Error('timeout')), timeoutMs) : undefined;
		try {
			await runHandler(
				this,
				job,
				data,
				{ ...record, attempts: 1 },
				controller.signal,
				log,
				async () => undefined,
			);
		} finally {
			if (timer) clearTimeout(timer);
		}
		return { id: record.id, duplicate: false };
	}

	/** Redis: a job dispatched in a transaction waits in the outbox table until the commit. */
	private async toOutbox(em: any, record: NewJob): Promise<DispatchResult> {
		if (typeof em.execute !== 'function') {
			throw new Error(
				'[kratosjs] dispatch({ em }) on the redis driver needs a SQL database for its outbox (MongoDB transactions are not supported). ' +
					'Dispatch after the transaction instead.',
			);
		}
		await em.execute(
			'insert into kratos_job_outbox (id, payload, created_at) values (?, ?, ?)',
			[record.id, JSON.stringify(record), this.now()],
			'run',
		);
		return { id: record.id, duplicate: false, deferred: true } as DispatchResult;
	}

	// --- admin and app API ------------------------------------------------------------

	get(id: string): Promise<JobRecord | null> {
		return this.store().get(id);
	}

	list(filter: JobListFilter = {}, page: JobListPage = { offset: 0, limit: 50 }) {
		return this.store().list(filter, page);
	}

	counts(): Promise<Record<JobState, number>> {
		return this.store().counts();
	}

	async cancel(id: string): Promise<JobState | null> {
		const before = await this.store().get(id);
		const state = await this.store().cancel(id, this.now());
		if (before?.state === 'queued' && state === 'cancelled') {
			const after = await this.store().get(id);
			if (after) await this.emit('job.cancelled', { job: summarize(after) });
		}
		return state;
	}

	async retry(id: string): Promise<boolean> {
		const ok = await this.store().retry(id, this.now());
		if (ok) {
			const job = await this.store().get(id);
			if (job) this.onDispatch?.(job.queue);
		}
		return ok;
	}

	listSchedules(): Promise<StoredSchedule[]> {
		return this.store().listSchedules();
	}

	pauseSchedule(name: string, paused = true): Promise<boolean> {
		return this.store().setSchedulePaused(name, paused, this.now());
	}

	runScheduleNow(name: string): Promise<boolean> {
		return this.store().runScheduleNow(name, this.now());
	}

	listWorkers(): Promise<WorkerInfo[]> {
		return this.store().listWorkers();
	}

	/** Record dispatches instead of storing them, for tests. */
	fake(): JobsFake {
		const record: Array<{ name: string; data: unknown; options: DispatchOptions }> = [];
		this.fakeRecord = record;
		const of = (job?: JobDefinition<any, any>) => (job ? record.filter(r => r.name === job.name) : [...record]);
		return {
			dispatched: of,
			assertDispatched: (job, match) => {
				const found = of(job).filter(r => !match || match(r.data));
				if (found.length === 0)
					throw new Error(
						`Expected job "${job.name}" to be dispatched${match ? ' with matching data' : ''}; it was not.`,
					);
			},
			assertNotDispatched: job => {
				if (of(job).length > 0)
					throw new Error(
						`Expected job "${job.name}" not to be dispatched; it was ${of(job).length} time(s).`,
					);
			},
			assertNothingDispatched: () => {
				if (record.length > 0)
					throw new Error(`Expected no jobs to be dispatched; ${record.map(r => r.name).join(', ')} were.`);
			},
			restore: () => {
				if (this.fakeRecord === record) this.fakeRecord = undefined;
			},
		};
	}
}

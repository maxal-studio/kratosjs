/**
 * The jobs pages: Jobs, Schedules and Workers, as core resources served from the job store (any
 * driver) through their own data adapter. Closed by default: `authorize` lets a user in only
 * when `jobs({ admin: { access } })` says so, or a declared permissions provider decides; job
 * data never leaves the server, error messages only with `admin: { errorMessages: true }`.
 */
import { assertFreshAuthOptions } from '../../auth/freshAuth.js';
import { DataAdapter, type AdapterReadOptions } from '../../adapters/database/DataAdapter.js';
import { BaseResource, type ResourceClass } from '../../BaseResource.js';
import { FormBuilder, TextInput } from '../../formbuilder/index.js';
import { t } from '../../i18n/serverT.js';
import type { QueryParams, QueryResult, RelationQueryParams } from '../../resource/types.js';
import { TableBuilder } from '../../tablebuilder/index.js';
import { Action } from '../../tablebuilder/table/actions/Action.js';
import { BadgeColumn } from '../../tablebuilder/table/columns/BadgeColumn.js';
import { TextColumn } from '../../tablebuilder/table/columns/TextColumn.js';
import { equalsRule } from '../../tablebuilder/table/tabs/tabRuleHelpers.js';
import type { JobManager, JobsAdminOptions } from '../JobManager.js';
import type { JobRecord, JobState } from '../types.js';
import { JOB_STATES } from '../types.js';

export const JOBS_SLUG = 'kratos-jobs';
export const JOB_SCHEDULES_SLUG = 'kratos-job-schedules';
export const JOB_WORKERS_SLUG = 'kratos-job-workers';

const STATE_COLORS: Record<JobState, string> = {
	queued: 'gray',
	running: 'info',
	completed: 'success',
	failed: 'danger',
	cancelled: 'warning',
};

function when(ms: number | Date | null | undefined): string {
	if (ms === null || ms === undefined) return '';
	const d = ms instanceof Date ? ms : new Date(ms);
	return `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

/** A stored schedule spec in words: `0 3 * * * (Europe/Tirane)`, `every 15 min`. */
export function describeSpec(spec: string): string {
	const cron = /^cron:(.*)\|([^|]*)$/.exec(spec);
	if (cron) return `${cron[1]} (${cron[2]})`;
	const every = /^every:(\d+)$/.exec(spec);
	if (!every) return spec;
	const ms = Number(every[1]);
	const [size, unit] = (
		[
			[86_400_000, 'd'],
			[3_600_000, 'h'],
			[60_000, 'min'],
			[1_000, 's'],
			[1, 'ms'],
		] as const
	).find(([unitMs]) => ms % unitMs === 0)!;
	return t('core:jobs.field.every', { interval: `${ms / size} ${unit}` });
}

/** The state of every equals rule on `field` in the list's tabs and query builders. */
function equalsIn(params: QueryParams, field: string): string | undefined {
	const out: string[] = [];
	const walk = (rules: any[]) => {
		for (const rule of rules ?? []) {
			if (rule?.data?.groups) for (const g of rule.data.groups) walk(g.rules);
			if (rule?.data?.operator === 'equals' && rule.data.settings?.field === field)
				out.push(String(rule.data.settings.value));
		}
	};
	for (const rules of Object.values(params.queryBuilders ?? {})) walk(rules as any[]);
	const filter = params.filters?.[field];
	if (typeof filter === 'string') out.push(filter);
	else if (filter && typeof filter === 'object' && typeof filter.value === 'string') out.push(filter.value);
	return out[0];
}

function paginate(page: number, perPage: number, total: number): QueryResult['pagination'] {
	const pages = Math.max(1, Math.ceil(total / perPage));
	return { page, limit: perPage, total, pages, hasNext: page < pages, hasPrev: page > 1 };
}

/** Read-only adapters: the pages change jobs only through their row actions. */
abstract class ReadOnlyAdapter extends DataAdapter {
	async create(): Promise<any> {
		throw new Error(t('core:jobs.readonly'));
	}
	async update(): Promise<any> {
		throw new Error(t('core:jobs.readonly'));
	}
	async delete(): Promise<{ deleted: any[] }> {
		throw new Error(t('core:jobs.readonly'));
	}
	async buildFiltersQuery(): Promise<any> {
		return {};
	}
	async listRelated(_params: RelationQueryParams): Promise<QueryResult> {
		return { data: [], pagination: paginate(1, 10, 0) };
	}
	async globalSearch(): Promise<any[]> {
		return [];
	}
}

class JobsAdapter extends ReadOnlyAdapter {
	constructor(
		private readonly manager: JobManager,
		private readonly options: JobsAdminOptions,
	) {
		super();
	}

	/** What a page may show of a job: never its data. */
	row(job: JobRecord): Record<string, unknown> {
		const error = job.errorName
			? this.options.errorMessages && job.errorMessage
				? `${job.errorName}: ${job.errorMessage}`
				: job.errorName
			: '';
		return {
			id: job.id,
			name: job.name,
			description: job.description ?? '',
			queue: job.queue,
			state: job.state,
			tries: `${job.attempts} / ${job.maxAttempts}`,
			priority: job.priority,
			runAt: when(job.runAt),
			createdAt: when(job.createdAt),
			startedAt: when(job.startedAt),
			finishedAt: when(job.finishedAt),
			schedule: job.schedule ?? '',
			worker: job.workerId ?? '',
			error,
		};
	}

	async findById(id: any, _options?: AdapterReadOptions): Promise<any | null> {
		const job = await this.manager.get(String(id));
		return job ? this.row(job) : null;
	}

	async findByIds(ids: any[]): Promise<any[]> {
		const jobs = await Promise.all(ids.map(id => this.manager.get(String(id))));
		return jobs.filter((j): j is JobRecord => !!j).map(j => this.row(j));
	}

	async list(params: QueryParams): Promise<QueryResult> {
		const page = Math.max(1, Math.floor(params.page ?? 1));
		const perPage = Math.min(100, Math.max(1, Math.floor(params.perPage ?? 25)));
		const state = equalsIn(params, 'state');
		const sort = params.sort === 'runAt' ? 'runAt' : params.sort === 'finishedAt' ? 'finishedAt' : 'createdAt';
		const { jobs, total } = await this.manager.list(
			{
				...(state && (JOB_STATES as readonly string[]).includes(state) ? { state: state as JobState } : {}),
				...(equalsIn(params, 'queue') ? { queue: equalsIn(params, 'queue') } : {}),
				...(params.search ? { search: String(params.search).slice(0, 100) } : {}),
			},
			{
				offset: (page - 1) * perPage,
				limit: perPage,
				sort,
				direction: params.sortDirection === 'asc' ? 'asc' : 'desc',
			},
		);
		return { data: jobs.map(j => this.row(j)), pagination: paginate(page, perPage, total) };
	}
}

class SchedulesAdapter extends ReadOnlyAdapter {
	constructor(private readonly manager: JobManager) {
		super();
	}

	private async rows(): Promise<Record<string, unknown>[]> {
		const inCode = new Map(this.manager.schedules().map(s => [s.name, s.spec()]));
		return (await this.manager.listSchedules()).map(s => ({
			id: s.name,
			name: s.name,
			job: s.job,
			spec: describeSpec(s.spec),
			nextRunAt: when(s.nextRunAt),
			lastRunAt: when(s.lastRunAt),
			paused: s.paused,
			status: s.paused
				? t('core:jobs.field.paused')
				: inCode.get(s.name) === s.spec
					? t('core:jobs.worker.alive')
					: '—',
			inCode: inCode.has(s.name),
		}));
	}

	async findById(id: any): Promise<any | null> {
		return (await this.rows()).find(r => r.id === String(id)) ?? null;
	}

	async findByIds(ids: any[]): Promise<any[]> {
		const wanted = new Set(ids.map(String));
		return (await this.rows()).filter(r => wanted.has(r.id as string));
	}

	async list(params: QueryParams): Promise<QueryResult> {
		const search = params.search?.toLowerCase();
		const rows = (await this.rows()).filter(r => !search || String(r.name).toLowerCase().includes(search));
		return { data: rows, pagination: paginate(1, Math.max(1, rows.length), rows.length) };
	}
}

class WorkersAdapter extends ReadOnlyAdapter {
	constructor(private readonly manager: JobManager) {
		super();
	}

	private async rows(): Promise<Record<string, unknown>[]> {
		const now = this.manager.now();
		return (await this.manager.listWorkers()).map(w => {
			const silentMin = Math.floor((now - w.lastSeenAt) / 60_000);
			return {
				id: w.id,
				host: w.host,
				pid: w.pid,
				queues: w.queues.join(', '),
				concurrency: w.concurrency,
				startedAt: when(w.startedAt),
				lastSeenAt: when(w.lastSeenAt),
				status:
					silentMin >= 2 ? t('core:jobs.worker.silent', { minutes: silentMin }) : t('core:jobs.worker.alive'),
			};
		});
	}

	async findById(id: any): Promise<any | null> {
		return (await this.rows()).find(r => r.id === String(id)) ?? null;
	}

	async findByIds(ids: any[]): Promise<any[]> {
		const wanted = new Set(ids.map(String));
		return (await this.rows()).filter(r => wanted.has(r.id as string));
	}

	async list(): Promise<QueryResult> {
		const rows = await this.rows();
		return { data: rows, pagination: paginate(1, Math.max(1, rows.length), rows.length) };
	}
}

/** Read-only text inputs for the view page. */
function viewForm(fields: Array<[string, string]>) {
	return FormBuilder.make().schema(fields.map(([name, key]) => TextInput.make(name).label(t(key)).readOnly()));
}

type Authorize = (user: any, panel: any) => Promise<boolean>;

/**
 * The jobs pages for a panel's jobs. `permissionsProvider()` is read per request, so a plugin
 * that declares itself in `register()` is seen.
 */
export function createJobsResources(
	manager: JobManager,
	options: JobsAdminOptions,
	hasPermissionsProvider: () => boolean,
): ResourceClass[] {
	const authorize: Authorize = async user => {
		if (!user) return false;
		if (options.access) return (await options.access(user)) === true;
		// A declared permissions provider decides through its capabilitiesFilter; nobody otherwise
		return hasPermissionsProvider();
	};
	const freshAuth = options.freshAuth === true ? {} : options.freshAuth || undefined;
	assertFreshAuthOptions(freshAuth); // a typo fails at start
	/** An action of these pages, asking for fresh auth when `admin.freshAuth` says so. */
	const pageAction = (name: string) => {
		const action = Action.make(name);
		return freshAuth ? action.requireFreshAuth(freshAuth) : action;
	};
	const group = () => options.navigationGroup ?? t('core:jobs.nav_group');

	const jobsAdapter = new JobsAdapter(manager, options);

	class JobsResource extends BaseResource {
		static slug = JOBS_SLUG;
		static icon = 'Timer';
		static readOnly = true;
		static canCreate = false;
		static canEdit = false;
		static canDelete = false;
		static globallySearchable = false;
		static navigationSort = 900;
		static authorize = authorize;
		static dataAdapter = () => jobsAdapter;
		static get navigationGroup() {
			return group();
		}
		static get label() {
			return t('core:jobs.jobs');
		}
		static get pluralLabel() {
			return t('core:jobs.jobs_plural');
		}

		static form() {
			return viewForm([
				['name', 'core:jobs.field.name'],
				['description', 'core:jobs.field.description'],
				['state', 'core:jobs.field.state'],
				['queue', 'core:jobs.field.queue'],
				['tries', 'core:jobs.field.tries'],
				['priority', 'core:jobs.field.priority'],
				['runAt', 'core:jobs.field.run_at'],
				['createdAt', 'core:jobs.field.created_at'],
				['startedAt', 'core:jobs.field.started_at'],
				['finishedAt', 'core:jobs.field.finished_at'],
				['schedule', 'core:jobs.field.schedule'],
				['worker', 'core:jobs.field.worker'],
				['error', 'core:jobs.field.error'],
			]);
		}

		static table() {
			return (
				TableBuilder.make()
					.columns([
						TextColumn.make('name').label(t('core:jobs.field.name')).searchable(),
						TextColumn.make('description').label(t('core:jobs.field.description')),
						BadgeColumn.make('state')
							.label(t('core:jobs.field.state'))
							.formatStateUsing((value: any) => t(`core:jobs.state.${value}`))
							// Keyed by the text the table gets: the state in the reader's language
							.colors(
								Object.fromEntries(JOB_STATES.map(s => [t(`core:jobs.state.${s}`), STATE_COLORS[s]])),
							),
						TextColumn.make('tries').label(t('core:jobs.field.tries')),
						TextColumn.make('queue').label(t('core:jobs.field.queue')),
						TextColumn.make('runAt').label(t('core:jobs.field.run_at')).sortable(),
						TextColumn.make('finishedAt').label(t('core:jobs.field.finished_at')).sortable(),
						TextColumn.make('error').label(t('core:jobs.field.error')),
					])
					.defaultSort('createdAt', 'desc')
					.exportable(false)
					// The table adds its own "All" tab in front of these
					.tabs(
						JOB_STATES.map(state => ({
							key: state,
							label: t(`core:jobs.state.${state}`),
							queryBuilder: [equalsRule('state', state, 'text')],
						})),
					)
					.actions([
						pageAction('retry')
							.label(t('core:jobs.action.retry'))
							.icon('RotateCcw')
							.visible(({ record }) => record?.state === 'failed' || record?.state === 'cancelled')
							.action(async data => {
								const ok = await manager.retry(String(data.records?.[0]?.id));
								return ok
									? { success: true, message: t('core:jobs.action.retried') }
									: { success: false, message: t('core:jobs.action.not_retried') };
							}),
						pageAction('cancel')
							.label(t('core:jobs.action.cancel'))
							.icon('Ban')
							.color('text-danger')
							.modalDescription(t('core:jobs.action.cancel_confirm'))
							.visible(({ record }) => record?.state === 'queued' || record?.state === 'running')
							.action(async data => {
								const state = await manager.cancel(String(data.records?.[0]?.id));
								if (state === 'cancelled')
									return { success: true, message: t('core:jobs.action.cancelled') };
								if (state === 'running')
									return { success: true, message: t('core:jobs.action.cancel_requested') };
								return { success: false, message: t('core:jobs.action.not_cancelled') };
							}),
					])
			);
		}
	}

	const schedulesAdapter = new SchedulesAdapter(manager);

	class JobSchedulesResource extends BaseResource {
		static slug = JOB_SCHEDULES_SLUG;
		static icon = 'CalendarClock';
		static readOnly = true;
		static canCreate = false;
		static canEdit = false;
		static canDelete = false;
		static globallySearchable = false;
		static navigationSort = 901;
		static authorize = authorize;
		static dataAdapter = () => schedulesAdapter;
		static get navigationGroup() {
			return group();
		}
		static get label() {
			return t('core:jobs.schedules');
		}
		static get pluralLabel() {
			return t('core:jobs.schedules_plural');
		}

		static form() {
			return viewForm([
				['name', 'core:jobs.field.schedule'],
				['job', 'core:jobs.field.name'],
				['spec', 'core:jobs.field.spec'],
				['nextRunAt', 'core:jobs.field.next_run_at'],
				['lastRunAt', 'core:jobs.field.last_run_at'],
				['status', 'core:jobs.field.status'],
			]);
		}

		static table() {
			return TableBuilder.make()
				.columns([
					TextColumn.make('name').label(t('core:jobs.field.schedule')).searchable(),
					TextColumn.make('job').label(t('core:jobs.field.name')),
					TextColumn.make('spec').label(t('core:jobs.field.spec')),
					TextColumn.make('nextRunAt').label(t('core:jobs.field.next_run_at')),
					TextColumn.make('lastRunAt').label(t('core:jobs.field.last_run_at')),
					TextColumn.make('status').label(t('core:jobs.field.status')),
				])
				.exportable(false)
				.actions([
					pageAction('pause')
						.label(t('core:jobs.action.pause'))
						.icon('Pause')
						.visible(({ record }) => record?.paused === false)
						.action(async data => {
							await manager.pauseSchedule(String(data.records?.[0]?.id), true);
							return { success: true, message: t('core:jobs.action.done') };
						}),
					pageAction('resume')
						.label(t('core:jobs.action.resume'))
						.icon('Play')
						.visible(({ record }) => record?.paused === true)
						.action(async data => {
							await manager.pauseSchedule(String(data.records?.[0]?.id), false);
							return { success: true, message: t('core:jobs.action.done') };
						}),
					pageAction('runNow')
						.label(t('core:jobs.action.run_now'))
						.icon('Zap')
						.modalDescription(t('core:jobs.action.run_now_confirm'))
						.visible(({ record }) => record?.inCode === true && !record?.paused)
						.action(async data => {
							const ok = await manager.runScheduleNow(String(data.records?.[0]?.id));
							return ok
								? { success: true, message: t('core:jobs.action.run_now_done') }
								: { success: false, message: t('core:jobs.action.not_run') };
						}),
				]);
		}
	}

	const workersAdapter = new WorkersAdapter(manager);

	class JobWorkersResource extends BaseResource {
		static slug = JOB_WORKERS_SLUG;
		static icon = 'Cpu';
		static readOnly = true;
		static canCreate = false;
		static canEdit = false;
		static canDelete = false;
		static globallySearchable = false;
		static navigationSort = 902;
		static authorize = authorize;
		static dataAdapter = () => workersAdapter;
		static get navigationGroup() {
			return group();
		}
		static get label() {
			return t('core:jobs.workers');
		}
		static get pluralLabel() {
			return t('core:jobs.workers_plural');
		}

		static form() {
			return viewForm([
				['host', 'core:jobs.field.host'],
				['pid', 'core:jobs.field.pid'],
				['queues', 'core:jobs.field.queues'],
				['concurrency', 'core:jobs.field.concurrency'],
				['startedAt', 'core:jobs.field.started_at'],
				['lastSeenAt', 'core:jobs.field.last_seen_at'],
				['status', 'core:jobs.field.status'],
			]);
		}

		static table() {
			return TableBuilder.make()
				.columns([
					TextColumn.make('host').label(t('core:jobs.field.host')),
					TextColumn.make('pid').label(t('core:jobs.field.pid')),
					TextColumn.make('queues').label(t('core:jobs.field.queues')),
					TextColumn.make('concurrency').label(t('core:jobs.field.concurrency')),
					TextColumn.make('lastSeenAt').label(t('core:jobs.field.last_seen_at')),
					TextColumn.make('status').label(t('core:jobs.field.status')),
				])
				.exportable(false);
		}
	}

	return [JobsResource, JobSchedulesResource, JobWorkersResource] as unknown as ResourceClass[];
}

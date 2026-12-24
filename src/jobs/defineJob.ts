import { toMs } from './duration.js';
import type { StandardSchemaV1 } from '../http/standardSchema.js';
import type { DispatchOptions, DispatchResult, JobOptions } from './types.js';

/** What a job dispatch needs from the panel's jobs; set when a panel lists the job. @internal */
export interface JobDispatcher {
	dispatch(job: JobDefinition<any, any>, data: unknown, options?: DispatchOptions): Promise<DispatchResult>;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.:\-/]{0,190}$/;

/** A job: its handler and options, and `dispatch()` to queue it. */
export interface JobDefinition<TData = unknown, TInput = TData> {
	readonly name: string;
	readonly options: JobOptions<TData, TInput>;
	/** Queue a run with `data` (validated by the job's schema). */
	dispatch(data: TInput, options?: DispatchOptions): Promise<DispatchResult>;
	/** @internal */
	_bind(dispatcher: JobDispatcher | undefined, owner: object | undefined): void;
	/** @internal */
	_owner(): object | undefined;
}

/**
 * Define a job. List it in `panel.jobs({ jobs: [...] })`; then `job.dispatch(data)` queues it from
 * anywhere in the app (a hook, an action, a route), and a worker runs `handle(data, ctx)`.
 *
 * ```ts
 * export const sendWelcome = defineJob({
 *   name: 'send-welcome',
 *   schema: z.object({ userId: z.number() }),
 *   async handle({ userId }, ctx) { ... },
 * });
 * ```
 */
export function defineJob<TSchema extends StandardSchemaV1>(
	options: JobOptions<StandardSchemaV1.InferOutput<TSchema>, StandardSchemaV1.InferInput<TSchema>> & {
		schema: TSchema;
	},
): JobDefinition<StandardSchemaV1.InferOutput<TSchema>, StandardSchemaV1.InferInput<TSchema>>;
export function defineJob<TData = void>(options: JobOptions<TData> & { schema?: undefined }): JobDefinition<TData>;
export function defineJob(options: JobOptions<any, any>): JobDefinition<any, any> {
	if (!options || typeof options.handle !== 'function') {
		throw new Error('[kratosjs] defineJob({ name, handle }): handle is required');
	}
	if (typeof options.name !== 'string' || !NAME.test(options.name)) {
		throw new Error(
			`[kratosjs] defineJob: the name ${JSON.stringify(options.name)} must be 1-191 letters, digits or _ . : - /, starting with a letter or digit`,
		);
	}
	if (options.attempts !== undefined && (!Number.isInteger(options.attempts) || options.attempts < 1)) {
		throw new Error(`[kratosjs] defineJob(${options.name}): attempts must be a whole number of at least 1`);
	}
	// Durations fail here, at definition, not in a worker at run time
	for (const key of ['timeout', 'giveUpAfter'] as const) {
		if (options[key] !== undefined) {
			const ms = toMs(options[key], `defineJob(${options.name}).${key}`);
			if (ms <= 0) throw new Error(`[kratosjs] defineJob(${options.name}): ${key} must be longer than 0`);
		}
	}
	if ('lease' in options) {
		throw new Error(
			`[kratosjs] defineJob(${options.name}): lease is a worker option (panel.work({ lease })); ` +
				'call ctx.heartbeat() in a long CPU-bound loop instead',
		);
	}
	let dispatcher: JobDispatcher | undefined;
	let owner: object | undefined;
	return {
		name: options.name,
		options,
		dispatch(data, dispatchOptions) {
			if (!dispatcher) {
				return Promise.reject(
					new Error(
						`[kratosjs] Job "${options.name}" is not listed in any panel's jobs({ jobs: [...] }), so it can't be dispatched.`,
					),
				);
			}
			return dispatcher.dispatch(this, data, dispatchOptions);
		},
		_bind(next, nextOwner) {
			// The latest panel that lists the job owns it: an app's tests build a panel per test
			// from one module of jobs, and a dispatch goes to the panel built last
			dispatcher = next;
			owner = next ? nextOwner : undefined;
		},
		_owner: () => owner,
	};
}

/**
 * The jobs tables, described once (the auth store's format): the MikroORM entities and the SQL
 * migrations of every dialect are built from this description. Instants are stored as integer
 * milliseconds since the epoch, so every dialect compares them the same way and no session time
 * zone or column precision can shift them.
 */
import type { EntitySchema } from '@mikro-orm/core';
import { buildEntity, type AuthColumn, type AuthTable } from '../../../auth/store/mikroOrm/schema.js';

const ms = (property: string, field: string, nullable = false): AuthColumn => ({
	property,
	field,
	kind: 'bigint',
	nullable,
});

export const JOBS_TABLE: AuthTable = {
	entity: 'KratosJob',
	table: 'kratos_jobs',
	primary: 'id',
	columns: [
		{ property: 'id', field: 'id', kind: 'string', length: 26 },
		{ property: 'name', field: 'name', kind: 'string', length: 191 },
		{ property: 'queue', field: 'queue', kind: 'string', length: 64 },
		{ property: 'state', field: 'state', kind: 'string', length: 16 },
		{ property: 'data', field: 'data', kind: 'mediumtext' },
		{ property: 'description', field: 'description', kind: 'string', length: 255, nullable: true },
		{ property: 'priority', field: 'priority', kind: 'int', default: 0 },
		{ property: 'attempts', field: 'attempts', kind: 'int', default: 0 },
		{ property: 'maxAttempts', field: 'max_attempts', kind: 'int' },
		{ property: 'releases', field: 'releases', kind: 'int', default: 0 },
		ms('runAt', 'run_at'),
		ms('createdAt', 'created_at'),
		ms('startedAt', 'started_at', true),
		ms('finishedAt', 'finished_at', true),
		ms('leaseUntil', 'lease_until', true),
		{ property: 'claimToken', field: 'claim_token', kind: 'string', length: 32, nullable: true },
		{ property: 'workerId', field: 'worker_id', kind: 'string', length: 128, nullable: true },
		// sha256 of the job name and the key, in hex: per job, exact on every collation
		{ property: 'uniqueKey', field: 'unique_key', kind: 'string', length: 64, nullable: true },
		ms('uniqueUntil', 'unique_until', true),
		{ property: 'uniqueWhile', field: 'unique_while', kind: 'string', length: 8, nullable: true },
		{ property: 'cancelRequested', field: 'cancel_requested', kind: 'int', default: 0 },
		{ property: 'locale', field: 'locale', kind: 'string', length: 35, nullable: true },
		{ property: 'schedule', field: 'schedule', kind: 'string', length: 191, nullable: true },
		{ property: 'errorName', field: 'error_name', kind: 'string', length: 191, nullable: true },
		{ property: 'errorMessage', field: 'error_message', kind: 'text', nullable: true },
		ms('giveUpAt', 'give_up_at', true),
	],
	indexes: [
		{ name: 'kratos_jobs_claim_idx', properties: ['state', 'queue', 'priority', 'runAt'] },
		{ name: 'kratos_jobs_lease_idx', properties: ['state', 'leaseUntil'] },
		{ name: 'kratos_jobs_finished_idx', properties: ['state', 'finishedAt'] },
		{ name: 'kratos_jobs_schedule_idx', properties: ['schedule', 'state'] },
		{ name: 'kratos_jobs_name_idx', properties: ['name'] },
		{ name: 'kratos_jobs_unique_key_unique', properties: ['uniqueKey'], unique: true },
	],
};

export const JOB_SCHEDULES_TABLE: AuthTable = {
	entity: 'KratosJobSchedule',
	table: 'kratos_job_schedules',
	primary: 'name',
	columns: [
		{ property: 'name', field: 'name', kind: 'string', length: 191 },
		{ property: 'job', field: 'job', kind: 'string', length: 191 },
		{ property: 'spec', field: 'spec', kind: 'string', length: 255 },
		ms('nextRunAt', 'next_run_at'),
		ms('lastRunAt', 'last_run_at', true),
		{ property: 'lastJobId', field: 'last_job_id', kind: 'string', length: 26, nullable: true },
		{ property: 'paused', field: 'paused', kind: 'int', default: 0 },
		// Raised by every write: ticks fire by compare-and-set on it
		{ property: 'version', field: 'version', kind: 'int', default: 0 },
		ms('updatedAt', 'updated_at'),
	],
	indexes: [],
};

/** One row per running worker process, refreshed by its heartbeat. */
export const JOB_WORKERS_TABLE: AuthTable = {
	entity: 'KratosJobWorker',
	table: 'kratos_job_workers',
	primary: 'id',
	columns: [
		{ property: 'id', field: 'id', kind: 'string', length: 128 },
		{ property: 'host', field: 'host', kind: 'string', length: 255 },
		{ property: 'pid', field: 'pid', kind: 'int' },
		{ property: 'queues', field: 'queues', kind: 'text' },
		{ property: 'concurrency', field: 'concurrency', kind: 'int' },
		ms('startedAt', 'started_at'),
		ms('lastSeenAt', 'last_seen_at'),
	],
	indexes: [{ name: 'kratos_job_workers_seen_idx', properties: ['lastSeenAt'] }],
};

/** Jobs dispatched in a transaction on the redis driver wait here until the commit. */
export const JOB_OUTBOX_TABLE: AuthTable = {
	entity: 'KratosJobOutbox',
	table: 'kratos_job_outbox',
	primary: 'id',
	columns: [
		{ property: 'id', field: 'id', kind: 'string', length: 26 },
		{ property: 'payload', field: 'payload', kind: 'mediumtext' },
		ms('createdAt', 'created_at'),
	],
	indexes: [{ name: 'kratos_job_outbox_created_idx', properties: ['createdAt'] }],
};

const cache = new Map<AuthTable, EntitySchema<any>>();

/** The entity of a jobs table (SQL only; one per process, as for the auth store). */
export function jobsEntity(table: AuthTable): EntitySchema<any> {
	let entity = cache.get(table);
	if (!entity) {
		entity = buildEntity(table, 'sql');
		cache.set(table, entity);
	}
	return entity;
}

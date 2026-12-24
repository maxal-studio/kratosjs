import { defineJob, schedule } from '@maxal_studio/kratosjs';

/**
 * Background jobs: work that should not hold up a request (emails, imports, reports, calls to
 * slow services). Dispatch one from anywhere after the panel started:
 *
 *   await logSignIn.dispatch({ userId: user.id });
 *
 * A job runs at least once: a worker that dies mid-job means the job runs again, so make
 * handlers safe to repeat (check whether the work is already done before doing it).
 * See https://docs.kratosjs.com/jobs/overview for tries, backoff, unique jobs and schedules.
 */
export const logSignIn = defineJob<{ userId: string | number }>({
	name: 'log-sign-in',
	attempts: 3,
	handle: async (data, ctx) => {
		ctx.log.info(`User ${data.userId} signed in`);
	},
});

/** A daily job at 03:00, Europe/Tirane time (cron with a time zone; DST handled). */
export const nightly = defineJob({
	name: 'nightly-cleanup',
	handle: async (_data, ctx) => {
		ctx.log.info('Nightly cleanup ran');
	},
});

export const jobs = [logSignIn, nightly];

export const schedules = [schedule('nightly-cleanup', nightly).cron('0 3 * * *', { tz: 'Europe/Tirane' })];

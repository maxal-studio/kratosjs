import 'dotenv/config';
import { createPanel } from './panel';

/**
 * A worker process: runs background jobs and schedules, serves no HTTP. Run it next to the web
 * process (npm run worker) when JOBS_IN_PROCESS=false; run as many as you need, on as many
 * machines: they share the jobs through the database.
 * SIGTERM / SIGINT: running jobs get 25 s to finish, then go back to the queue.
 */
createPanel()
	.work({ concurrency: Number(process.env.JOBS_CONCURRENCY ?? 5) })
	.catch((error: unknown) => {
		console.error('Failed to start the worker:', error);
		process.exit(1);
	});

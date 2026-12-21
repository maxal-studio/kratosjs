/**
 * Prune the auth store at start and then every 24 hours (plan section 3): expired sessions,
 * tokens, codes and counters go in batches. The timer is unref'd (it never keeps the process
 * alive); `stop()` clears it and waits for a prune that is running, so the panel can close the
 * database after it.
 */
import { getLogger } from '../../http/logger.js';
import type { AuthStore } from './types.js';

export interface AuthStorePruneOptions {
	/** Time between prunes. Default 24 hours. */
	intervalMs?: number;
	/** Prune once at once (start). Default true. */
	runAtStart?: boolean;
	/** The clock. Default `() => new Date()`. */
	now?: () => Date;
	/** Called with what each prune removed. */
	onPruned?: (result: Awaited<ReturnType<AuthStore['prune']>>) => void;
	/** Called when a prune fails (the schedule goes on). Default: logged as an error. */
	onError?: (error: unknown) => void;
}

export interface AuthStorePruneSchedule {
	/** Run a prune now (skipped while one is running; resolves when it ends). */
	runNow(): Promise<void>;
	/** Stop the timer and wait for a running prune. */
	stop(): Promise<void>;
}

export const DEFAULT_PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Start pruning `store` (see the file comment). */
export function scheduleAuthStorePrune(
	store: Pick<AuthStore, 'prune'>,
	options: AuthStorePruneOptions = {},
): AuthStorePruneSchedule {
	const intervalMs = options.intervalMs ?? DEFAULT_PRUNE_INTERVAL_MS;
	if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
		throw new Error('[kratosjs] scheduleAuthStorePrune: intervalMs must be a positive number.');
	}
	const now = options.now ?? (() => new Date());
	const onError =
		options.onError ?? ((error: unknown) => getLogger().error('Pruning the auth store failed', { error }));
	let running: Promise<void> | undefined;
	let stopped = false;

	const runNow = (): Promise<void> => {
		if (stopped) return Promise.resolve();
		running ??= (async () => {
			try {
				const result = await store.prune(now());
				options.onPruned?.(result);
			} catch (error) {
				onError(error);
			} finally {
				running = undefined;
			}
		})();
		return running;
	};

	const timer = setInterval(() => void runNow(), intervalMs);
	timer.unref?.();
	if (options.runAtStart !== false) void runNow();

	return {
		runNow,
		async stop() {
			stopped = true;
			clearInterval(timer);
			await running;
		},
	};
}

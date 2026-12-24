/**
 * The Redis driver's entry: loaded with `import()` only when `jobs({ driver: { driver: 'redis' } })`
 * is configured, so `@redis/client` (an optional peer) is needed only then.
 */
import type { KratosLogger } from '../../../http/logger.js';
import type { RedisDriverConfig } from '../../JobManager.js';
import { RedisJobStore, type RedisCommander } from './RedisJobStore.js';

export { RedisJobStore } from './RedisJobStore.js';

async function loadClient(): Promise<typeof import('@redis/client')> {
	try {
		return await import('@redis/client');
	} catch (error) {
		const failure = new Error(
			"[kratosjs] jobs({ driver: { driver: 'redis' } }) needs the @redis/client package: npm install @redis/client",
		);
		(failure as { cause?: unknown }).cause = error;
		throw failure;
	}
}

/** Connect and check the server keeps jobs (no eviction; persistence is warned about). */
export async function createRedisJobStore(config: RedisDriverConfig, logger: KratosLogger): Promise<RedisJobStore> {
	const { createClient } = await loadClient();
	const url = config.url ?? process.env.REDIS_URL;
	let lastError = 0;
	const client = createClient({
		...(url ? { url } : {}),
		...(config.options ?? {}),
		// A command during an outage fails at once (the worker backs off) instead of piling up
		disableOfflineQueue: true,
	} as any);
	client.on('error', (error: Error) => {
		const now = Date.now();
		if (now - lastError > 30_000) {
			lastError = now;
			logger.warn('[kratosjs] jobs: Redis connection error (retrying)', { error: error?.message });
		}
	});
	const connecting = client.connect();
	let timer: NodeJS.Timeout | undefined;
	try {
		await Promise.race([
			connecting,
			new Promise((_, reject) => {
				timer = setTimeout(
					() =>
						reject(
							new Error(
								`[kratosjs] jobs: could not connect to Redis${url ? ` at ${redact(url)}` : ''} within 10 s`,
							),
						),
					10_000,
				);
			}),
		]);
	} catch (error) {
		client.destroy?.();
		throw error;
	} finally {
		if (timer) clearTimeout(timer);
	}
	await checkServer(client as unknown as RedisCommander, logger);
	return new RedisJobStore(client as unknown as RedisCommander, { prefix: config.prefix });
}

function redact(url: string): string {
	return url.replace(/\/\/[^@/]*@/, '//***@');
}

async function checkServer(client: RedisCommander, logger: KratosLogger): Promise<void> {
	try {
		const policy = (await client.sendCommand<any>(['CONFIG', 'GET', 'maxmemory-policy'])) ?? [];
		const value = Array.isArray(policy) ? policy[1] : policy['maxmemory-policy'];
		if (value && value !== 'noeviction') {
			logger.warn(
				`[kratosjs] jobs: Redis maxmemory-policy is "${value}": when memory runs out Redis may delete jobs. Set it to noeviction.`,
			);
		}
		const aof = (await client.sendCommand<any>(['CONFIG', 'GET', 'appendonly'])) ?? [];
		const appendonly = Array.isArray(aof) ? aof[1] : aof.appendonly;
		if (appendonly === 'no') {
			logger.warn(
				'[kratosjs] jobs: Redis runs without appendonly (AOF): jobs queued since the last snapshot are lost if Redis restarts. Set appendonly yes.',
			);
		}
	} catch {
		// Managed Redis often refuses CONFIG: nothing to check
	}
}

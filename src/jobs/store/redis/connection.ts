/**
 * The driver's connection. `@redis/client` reconnects when a socket closes, but a connection that
 * goes silent (a failover, a NAT or load balancer that forgot it, a paused server) stays open and
 * its commands never answer. Here each command has a time limit, and a connection that missed it,
 * or that can't get ready, is replaced by a new one.
 *
 * A command that timed out may still have run: claims are undone by token (`unclaim`), settles
 * are fenced, and a dispatch that throws may have been stored.
 */
import type { KratosLogger } from '../../../http/logger.js';
import { monotonic, withTimeout } from '../../timing.js';
import type { RedisCommander } from './RedisJobStore.js';

const COMMAND_TIMEOUT_MS = 10_000;

/** What this needs of `createClient()`. */
export interface RawRedisClient {
	readonly isReady: boolean;
	sendCommand<T = unknown>(args: ReadonlyArray<string>): Promise<T>;
	connect(): Promise<unknown>;
	close(): Promise<unknown>;
	destroy(): void;
}

export class RedisConnection implements RedisCommander {
	private client: RawRedisClient;
	private notReadySince?: number;
	private closed = false;

	constructor(
		private readonly create: () => RawRedisClient,
		private readonly logger: KratosLogger,
		private readonly timeoutMs = COMMAND_TIMEOUT_MS,
	) {
		this.client = create();
	}

	/** The first connection: fails when there is none within the time limit. */
	async connect(): Promise<void> {
		try {
			await withTimeout(Promise.resolve(this.client.connect()), this.timeoutMs, 'connecting to Redis');
		} catch (error) {
			this.closed = true;
			this.discard(this.client);
			throw error;
		}
	}

	async sendCommand<T = unknown>(args: ReadonlyArray<string>): Promise<T> {
		if (this.client.isReady) this.notReadySince = undefined;
		else {
			this.notReadySince ??= monotonic();
			// Also a reconnect whose handshake is never answered ends here
			if (monotonic() - this.notReadySince > this.timeoutMs) this.replace(this.client);
		}
		const client = this.client;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				reject(new Error(`Redis did not answer within ${this.timeoutMs} ms`));
				this.replace(client);
			}, this.timeoutMs);
		});
		try {
			return await Promise.race([client.sendCommand<T>(args), timeout]);
		} finally {
			clearTimeout(timer);
		}
	}

	async close(): Promise<void> {
		this.closed = true;
		const client = this.client;
		try {
			await withTimeout(Promise.resolve(client.close()), this.timeoutMs, 'closing Redis');
		} catch {
			this.discard(client);
		}
	}

	private replace(client: RawRedisClient): void {
		if (this.closed || client !== this.client) return;
		this.logger.warn('[kratosjs] jobs: the Redis connection stopped answering; opening a new one');
		this.notReadySince = undefined;
		this.client = this.create();
		// A failed attempt leaves the client not ready, so a later command replaces it
		Promise.resolve(this.client.connect()).catch(() => undefined);
		this.discard(client);
	}

	private discard(client: RawRedisClient): void {
		try {
			client.destroy();
		} catch {
			// already closed
		}
	}
}

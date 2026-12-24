/**
 * The store's clock as seen from this process. Leases, due times and windows are compared by
 * every process that shares the store, so they must use one clock: the store's. This measures it
 * (a round trip, halved) and then advances it with the monotonic clock, re-measuring every
 * minute — a step of this server's wall clock (NTP, a wrong time zone) changes nothing.
 */
export interface JobClock {
	/** Milliseconds on the store's clock. */
	now(): number;
	/** Measure again (also done lazily every minute). */
	sync(): Promise<void>;
}

const RESYNC_MS = 60_000;

function monotonicMs(): number {
	return Number(process.hrtime.bigint() / 1_000_000n);
}

export function storeClock(read: () => Promise<number>): JobClock {
	let base: number | undefined;
	let mono = 0;
	let pending: Promise<void> | undefined;
	const sync = async (): Promise<void> => {
		pending ??= (async () => {
			try {
				const before = monotonicMs();
				const storeNow = await read();
				const after = monotonicMs();
				base = storeNow + (after - before) / 2;
				mono = after;
			} finally {
				pending = undefined;
			}
		})();
		return pending;
	};
	return {
		now() {
			const m = monotonicMs();
			if (base === undefined) return Date.now();
			if (m - mono > RESYNC_MS) sync().catch(() => undefined);
			return Math.floor(base + (m - mono));
		},
		sync,
	};
}

/** A clock tests move by hand. */
export function manualClock(start = Date.now()): JobClock & { advance(ms: number): void; set(ms: number): void } {
	let current = start;
	return {
		now: () => current,
		sync: async () => {},
		advance(ms: number) {
			current += ms;
		},
		set(ms: number) {
			current = ms;
		},
	};
}

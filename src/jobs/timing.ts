/** Reject when `promise` takes longer than `ms` (the call itself is left to finish). */
export function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
		timer.unref?.();
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Milliseconds on a clock that is never set back or forward. */
export function monotonic(): number {
	return Number(process.hrtime.bigint() / 1_000_000n);
}

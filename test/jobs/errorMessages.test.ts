/** `jobs({ storeErrorMessages: false })`: a failed try keeps the error's name, never its message. */
import { afterEach, describe, expect, it } from 'vitest';
import { JobManager } from '../../src/jobs/JobManager';
import { Worker } from '../../src/jobs/Worker';
import { MemoryJobStore } from '../../src/jobs/store/MemoryJobStore';
import { defineJob } from '../../src/jobs/defineJob';
import { getLogger } from '../../src/http/logger';

class PaymentError extends Error {
	name = 'PaymentError';
}

let worker: Worker | undefined;
afterEach(async () => {
	await worker?.stop();
	worker = undefined;
});

async function failOnce(storeErrorMessages?: boolean) {
	const job = defineJob({
		name: 'charge',
		attempts: 1,
		handle: async () => {
			throw new PaymentError('card of jane@example.com declined');
		},
	});
	const manager = new JobManager(
		{ getOrm: () => undefined, getLogger: () => getLogger(), panel: null },
		{ jobs: [job], ...(storeErrorMessages === undefined ? {} : { storeErrorMessages }) },
	);
	await manager.boot(new MemoryJobStore());
	worker = new Worker(manager, { pollInterval: 20, lease: '15s' });
	await worker.start();
	const { id } = await job.dispatch(undefined);
	for (let i = 0; i < 100 && (await manager.get(id))?.state !== 'failed'; i++)
		await new Promise(r => setTimeout(r, 20));
	return manager.get(id);
}

describe('stored error messages', () => {
	it('kept by default', async () => {
		const job = await failOnce();
		expect(job?.state).toBe('failed');
		expect(job?.errorName).toBe('PaymentError');
		expect(job?.errorMessage).toBe('card of jane@example.com declined');
	});

	it('storeErrorMessages: false keeps the name only', async () => {
		const job = await failOnce(false);
		expect(job?.state).toBe('failed');
		expect(job?.errorName).toBe('PaymentError');
		expect(job?.errorMessage ?? '').toBe('');
	});
});

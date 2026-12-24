import { MemoryJobStore } from '../../src/jobs/store/MemoryJobStore';
import { jobStoreContract } from './storeContract';

jobStoreContract('memory', async () => {
	let store = new MemoryJobStore();
	const harness = {
		get store() {
			return store;
		},
		reset: async () => {
			store = new MemoryJobStore();
		},
		close: async () => {},
	};
	return harness;
});

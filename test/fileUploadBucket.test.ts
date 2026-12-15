import { describe, expect, it } from 'vitest';
import { FileUpload } from '../src';

// `.disk('s3')` was serialized as `disk`, but the admin client and the server's media
// code read `bucket`: files went to the default adapter whatever disk was set.
describe('FileUpload bucket', () => {
	it('serializes disk() (or storage()) as the bucket the client and server use', () => {
		expect(FileUpload.make('a').disk('s3').toJSON().bucket).toBe('s3');
		expect(FileUpload.make('b').storage('archive').toJSON().bucket).toBe('archive');
		expect(FileUpload.make('c').toJSON().bucket).toBeUndefined();
	});
});

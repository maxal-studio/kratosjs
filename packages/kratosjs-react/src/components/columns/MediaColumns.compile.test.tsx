import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { VideoColumnComponent } from './VideoColumnComponent';
import { MediaColumnComponent } from './MediaColumnComponent';

/** Count `new Function(...)` compilations while rendering. */
function countCompilations() {
	const RealFunction = globalThis.Function;
	const counter = { count: 0 };
	vi.stubGlobal(
		'Function',
		new Proxy(RealFunction, {
			construct(target, args) {
				counter.count++;
				return Reflect.construct(target, args);
			},
		}),
	);
	return counter;
}

afterEach(() => vi.unstubAllGlobals());

const record = { clip: { url: 'https://cdn.test/v.mp4' }, poster: 'https://cdn.test/p.jpg' };

describe('media columns compile serialized functions once', () => {
	it('VideoColumnComponent thumbnailFn', () => {
		const column = { name: 'clip', thumbnailFn: '(value, record) => record.poster' } as any;
		const counter = countCompilations();
		for (let i = 0; i < 3; i++) render(<VideoColumnComponent column={column} record={record} rowIndex={i} />);
		expect(counter.count).toBeLessThanOrEqual(1);
	});

	it('MediaColumnComponent mediaTypeFn / thumbnailFn', () => {
		const column = {
			name: 'clip',
			mediaTypeFn: "() => 'video'",
			thumbnailFn: '(value, record) => record.poster',
		} as any;
		const counter = countCompilations();
		for (let i = 0; i < 3; i++) render(<MediaColumnComponent column={column} record={record} rowIndex={i} />);
		expect(counter.count).toBeLessThanOrEqual(2);
	});
});

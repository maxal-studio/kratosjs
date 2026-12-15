import { describe, expect, it, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';
import { ImageColumnComponent } from './ImageColumnComponent';

const media = (name: string) => ({
	key: `${name}.jpg`,
	url: `https://cdn.test/${name}.jpg`,
	variants: { thumbnail: { key: `${name}-thumb.jpg`, url: `https://cdn.test/${name}-thumb.jpg` } },
});

describe('ImageColumnComponent', () => {
	it('shows the thumbnail variant in the table, lazily', () => {
		const { container } = render(
			<ImageColumnComponent column={{ name: 'cover' } as any} record={{ cover: media('a') }} rowIndex={0} />,
		);
		const img = container.querySelector('img')!;
		expect(img.getAttribute('src')).toBe('https://cdn.test/a-thumb.jpg');
		expect(img.getAttribute('loading')).toBe('lazy');
		expect(img.getAttribute('decoding')).toBe('async');
	});

	it('uses the thumbnail for every image of a gallery', () => {
		const { container } = render(
			<ImageColumnComponent
				column={{ name: 'gallery', circular: true } as any}
				record={{ gallery: [media('a'), media('b')] }}
				rowIndex={0}
			/>,
		);
		const srcs = [...container.querySelectorAll('img')].map(i => i.getAttribute('src'));
		expect(srcs).toEqual(['https://cdn.test/a-thumb.jpg', 'https://cdn.test/b-thumb.jpg']);
		container.querySelectorAll('img').forEach(i => expect(i.getAttribute('loading')).toBe('lazy'));
	});

	it('falls back to the original url without a thumbnail', () => {
		const { container } = render(
			<ImageColumnComponent
				column={{ name: 'cover' } as any}
				record={{ cover: { key: 'a.jpg', url: 'https://cdn.test/a.jpg' } }}
				rowIndex={0}
			/>,
		);
		expect(container.querySelector('img')!.getAttribute('src')).toBe('https://cdn.test/a.jpg');
	});

	it('previews the full-size image, not the thumbnail', () => {
		const { container } = render(
			<ImageColumnComponent
				column={{ name: 'cover', clickable: true } as any}
				record={{ cover: media('a') }}
				rowIndex={0}
			/>,
		);
		fireEvent.click(container.querySelector('img')!);
		const srcs = [...container.querySelectorAll('img')].map(i => i.getAttribute('src'));
		expect(srcs).toContain('https://cdn.test/a.jpg');
	});
});

describe('ImageColumnComponent link click', () => {
	it('opens http(s) urls and refuses javascript: urls', () => {
		const open = vi.spyOn(window, 'open').mockImplementation(() => null);
		const column = { name: 'cover', clickable: true, clickAction: 'link' } as any;
		const { container, unmount } = render(
			<ImageColumnComponent column={column} record={{ cover: media('a') }} rowIndex={0} />,
		);
		fireEvent.click(container.querySelector('img')!);
		expect(open).toHaveBeenCalledWith('https://cdn.test/a.jpg', '_blank', 'noopener,noreferrer');
		unmount();
		open.mockClear();

		const bad = render(
			<ImageColumnComponent column={column} record={{ cover: { url: 'javascript:alert(1)' } }} rowIndex={0} />,
		);
		fireEvent.click(bad.container.querySelector('img')!);
		expect(open).not.toHaveBeenCalled();
		open.mockRestore();
	});
});

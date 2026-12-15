import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { render, waitFor } from '@testing-library/react';
import { Icon } from './Icon';

describe('Icon', () => {
	it('renders the icons the admin chrome uses on the first render', () => {
		const { container } = render(<Icon name="Check" />);
		expect(container.querySelector('svg.lucide-check')).not.toBeNull();
	});

	it('loads any other Lucide icon on demand', async () => {
		const { container } = render(<Icon name="Rocket" size={20} className="x" />);
		await waitFor(() => expect(container.querySelector('svg.lucide-rocket')).not.toBeNull());
		const svg = container.querySelector('svg')!;
		expect(svg.getAttribute('width')).toBe('20');
		expect(svg.getAttribute('class')).toContain('x');
	});

	it('resolves aliases and *Icon / Lucide* export names', async () => {
		const { container } = render(
			<>
				<Icon name="Loader2" />
				<Icon name="AlertCircle" />
				<Icon name="RocketIcon" />
				<Icon name="LucideAnchor" />
			</>,
		);
		await waitFor(() => expect(container.querySelectorAll('svg')).toHaveLength(4));
	});

	it('renders a loaded icon synchronously on the next mount', async () => {
		const first = render(<Icon name="Bike" />);
		await waitFor(() => expect(first.container.querySelector('svg')).not.toBeNull());
		first.unmount();
		const { container } = render(<Icon name="Bike" />);
		expect(container.querySelector('svg')).not.toBeNull();
	});

	it('renders nothing (and warns) for an unknown name', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { container } = render(<Icon name="DefinitelyNotAnIcon" />);
		await waitFor(() => expect(warn).toHaveBeenCalled());
		expect(container.querySelector('svg')).toBeNull();
		warn.mockRestore();
	});

	it('does not pull the whole Lucide namespace into the bundle', () => {
		const src = fs.readFileSync(path.join(__dirname, 'Icon.tsx'), 'utf8');
		expect(src).not.toMatch(/import\s+\*\s+as\s+\w+\s+from\s+'lucide-react'/);
	});
});

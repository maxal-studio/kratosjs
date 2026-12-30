import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ResourceModalProvider } from '../../contexts/ResourceModalContext';
import { BlockRenderer } from './BlockRenderer';

const Address = () => <output>{useLocation().pathname}</output>;
const show = (block: Record<string, unknown>) =>
	render(
		<MemoryRouter>
			<ResourceModalProvider>
				<BlockRenderer block={{ type: 'text', tone: 'neutral', ...block }} />
				<Address />
			</ResourceModalProvider>
		</MemoryRouter>,
	);

describe('TextBlock', () => {
	it('shows its title once, its text as text, and follows a link inside the panel', async () => {
		show({ title: 'Reviews', text: '<b>3</b> wait', tone: 'warning', link: { label: 'Open', url: '/reviews' } });
		expect(screen.getAllByText('Reviews')).toHaveLength(1);
		expect(screen.getByText('<b>3</b> wait')).toBeInTheDocument();
		await userEvent.click(screen.getByRole('link', { name: 'Open' }));
		expect(screen.getByRole('status')).toHaveTextContent('/reviews');
	});

	it('opens an address outside the panel in a new tab', () => {
		show({ text: 'x', link: { label: 'Docs', url: 'https://example.com' } });
		const link = screen.getByRole('link', { name: 'Docs' });
		expect(link).toHaveAttribute('href', 'https://example.com');
		expect(link).toHaveAttribute('rel', 'noopener noreferrer');
	});
});

import { expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { RecordActions } from './RecordActions';

const show = (props: Partial<React.ComponentProps<typeof RecordActions>>) =>
	render(
		<RecordActions
			actions={[]}
			canEdit={false}
			canDelete={false}
			onAction={vi.fn()}
			onEdit={vi.fn()}
			onDelete={vi.fn()}
			{...props}
		/>,
	).container.firstElementChild!;

it('the bar of a record without actions is empty, so it is not shown', () => {
	expect(show({})).toBeEmptyDOMElement();
});

it.each([
	[{ canEdit: true }, 'Edit'],
	[{ canDelete: true }, 'Delete'],
	[{ actions: [{ name: 'ship', label: 'Ship' }] }, 'Ship'],
])('%o shows its button', (props, name) => {
	show(props);
	expect(screen.getByRole('button', { name })).toBeInTheDocument();
});

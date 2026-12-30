import { expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmProvider, useConfirm } from './ConfirmDialog';

const answered = vi.fn();
function Ask({ danger }: { danger?: boolean }) {
	const confirm = useConfirm();
	return <button onClick={() => confirm({ message: 'Sure?', danger }).then(answered)}>Ask</button>;
}

it.each([
	[true, 'Cancel', false],
	[undefined, 'Confirm', true],
])('with danger: %s, it opens on %s, which Enter presses', async (danger, focused, answer) => {
	answered.mockReset();
	const user = userEvent.setup();
	render(
		<ConfirmProvider>
			<Ask danger={danger} />
		</ConfirmProvider>,
	);
	await user.click(screen.getByRole('button', { name: 'Ask' }));
	expect(screen.getByRole('button', { name: focused })).toHaveFocus();
	await user.keyboard('{Enter}');
	expect(answered).toHaveBeenCalledWith(answer);
});

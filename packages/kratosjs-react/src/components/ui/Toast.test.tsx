import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ToastProvider, useToast } from './Toast';

function Buttons() {
	const toast = useToast();
	return (
		<>
			<button onClick={() => toast.success('Saved')}>save</button>
			<button onClick={() => toast.error('No connection')}>fail</button>
		</>
	);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const pass = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it('a message goes away by itself, an error later, and never while the pointer is on it', () => {
	render(
		<ToastProvider>
			<Buttons />
		</ToastProvider>,
	);
	fireEvent.click(screen.getByText('save'));
	fireEvent.click(screen.getByText('fail'));
	pass(4500);
	expect(screen.queryByText('Saved')).toBeNull();
	expect(screen.getByText('No connection')).toBeInTheDocument();

	fireEvent.mouseEnter(screen.getByText('No connection').parentElement!);
	pass(60_000);
	expect(screen.getByText('No connection')).toBeInTheDocument();
	fireEvent.mouseLeave(screen.getByText('No connection').parentElement!);
	pass(8500);
	expect(screen.queryByText('No connection')).toBeNull();
});
